// Storage behind proxies: named by the code that works on it, before and after an upgrade.
import { writeFileSync } from 'node:fs'
import { assert, flat, step, until, withStudio } from './harness.mjs'

const SOURCE = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

library Sums {
    function up(mapping(address => uint256) storage m, uint256 by) public {
        m[msg.sender] += by;
    }
}

contract CountV1 {
    uint256 public count;
    mapping(address => uint256) public points;

    function add(uint256 by) external {
        count += by;
        Sums.up(points, by);
    }
}

/// Puts a variable in front of the others: the classic mistake.
contract CountV2 {
    address public owner;
    uint256 public count;

    function add(uint256 by) external {
        count += by;
    }
}

abstract contract Forward {
    function _logic() internal view virtual returns (address);

    fallback() external payable {
        address logic = _logic();
        assembly {
            calldatacopy(0, 0, calldatasize())
            let ok := delegatecall(gas(), logic, 0, calldatasize(), 0, 0)
            returndatacopy(0, 0, returndatasize())
            switch ok
            case 0 { revert(0, returndatasize()) }
            default { return(0, returndatasize()) }
        }
    }
}

contract Fixed1967 is Forward {
    bytes32 constant SLOT = bytes32(uint256(keccak256("eip1967.proxy.implementation")) - 1);

    constructor(address logic) {
        upgradeTo(logic);
    }

    function upgradeTo(address logic) public {
        bytes32 slot = SLOT;
        assembly { sstore(slot, logic) }
    }

    function _logic() internal view override returns (address a) {
        bytes32 slot = SLOT;
        assembly { a := sload(slot) }
    }
}

contract Beacon {
    address public implementation;

    constructor(address logic) {
        implementation = logic;
    }
}

contract ViaBeacon is Forward {
    bytes32 constant SLOT = bytes32(uint256(keccak256("eip1967.proxy.beacon")) - 1);

    constructor(address beacon) {
        bytes32 slot = SLOT;
        assembly { sstore(slot, beacon) }
    }

    function _logic() internal view override returns (address) {
        bytes32 slot = SLOT;
        address beacon;
        assembly { beacon := sload(slot) }
        return Beacon(beacon).implementation();
    }
}

/// Keeps its pointer where the logic keeps its first variable.
contract Colliding is Forward {
    address public target;

    constructor(address logic) {
        target = logic;
    }

    function _logic() internal view override returns (address) {
        return target;
    }
}
`
const TEST = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
import {Test} from "forge-std/Test.sol";
import {CountV1, Fixed1967} from "../src/Proxies.sol";

contract ProxiesTest is Test {
    function test_Behind() public {
        CountV1 c = CountV1(address(new Fixed1967(address(new CountV1()))));
        c.add(4);
        require(c.count() == 5, "not five");
    }
}
`

await withStudio(async ({ page, project, inPage, app, node, open, shot }) => {
  const root = await project('starter')
  writeFileSync(`${root}/src/Proxies.sol`, SOURCE)
  writeFileSync(`${root}/test/Proxies.t.sol`, TEST)
  await inPage(async () => { if (!(await window.studio.build())) throw new Error('build failed') })
  await node()
  const h = await app(async (c, s) => {
    const find = (n) => s.shared.find(n)
    const lib = await c.deploy(find('Sums'))
    // Link by hand, as forge would.
    const at = lib.address.slice(2).toLowerCase()
    const link = (code) => code.replace(/__\$[0-9a-f]{34}\$__/g, at)
    const plain = find('CountV1')
    const v1 = { ...plain, bytecode: link(plain.bytecode), deployedBytecode: link(plain.deployedBytecode) }
    const one = await c.deploy(v1), two = await c.deploy(find('CountV2'))
    s.labelAddress(one.address, 'CountV1', plain)
    const proxy = await c.deploy(find('Fixed1967'), [one.address])
    const as = (address, contract) => ({ address, contract })
    const added = await c.write(as(proxy.address, plain), 'add', [7n])
    const before = Number(added.blockNumber)
    const upgraded = await c.write(proxy, 'upgradeTo', [two.address])
    const after = await c.write(as(proxy.address, find('CountV2')), 'add', [2n])
    const beacon = await c.deploy(find('Beacon'), [two.address])
    const via = await c.deploy(find('ViaBeacon'), [beacon.address])
    await c.write(as(via.address, find('CountV2')), 'add', [9n])
    const colliding = await c.deploy(find('Colliding'), [two.address])
    // Goes through, but writes the owner's slot of nobody: count is slot 1 in the logic, and slot 0 is shared.
    const collided = await c.write(as(colliding.address, find('CountV2')), 'add', [3n])
    return { proxy: proxy.address, via: via.address, colliding: colliding.address, two: two.address, before, added: added.transactionHash, upgraded: upgraded.transactionHash, after: after.transactionHash, collided: collided.transactionHash }
  })

  // ---- what a transaction changed
  const tx = await open('transaction')
  const changes = async (hash) => {
    await inPage((x) => window.studio.openTx(x), hash)
    await tx.locator('.tx-head').getByTitle(hash).waitFor()
    await tx.getByRole('tab', { name: 'State' }).click()
    await tx.locator('.tx-state').first().waitFor()
    return async () => (await tx.locator('.tx-state tr').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ')).join('\n')
  }
  let rows = await changes(h.added)
  // Also what a library wrote for the logic.
  await until(async () => /^count 0 7 \+7$/m.test(await rows()) && /^points\[Alice\] 0 7 \+7$/m.test(await rows()), 'the names of the logic')
  await shot('proxy-changes')
  rows = await changes(h.upgraded)
  await until(async () => /^implementation \(ERC-1967\) CountV1 CountV2/m.test(await rows()), 'the pointer')
  // The first transaction after the upgrade reads the storage as the new code does.
  rows = await changes(h.after)
  await until(async () => /^count 0 2 \+2$/m.test(await rows()), 'the names of the new logic')
  rows = await changes(h.added)
  await until(async () => /^count 0 7 \+7$/m.test(await rows()), 'an old transaction by the logic of its time')
  step('state changes behind a proxy have the names of the code that made them')

  // ---- the debugger
  const d = await open('debugger')
  const storage = async (target, expected) => {
    await inPage((t) => window.studio.debug(t), target)
    await until(async () => !(await d.getByText('Tracing…').count()) && (await d.locator('.dbg-scrub').count()), 'the trace')
    await d.getByRole('tab', { name: /^Storage/ }).click()
    await d.locator('.dbg-scrub input').fill(String(await d.locator('.dbg-scrub input').getAttribute('max')))
    const seen = () => d.locator('.dbg-slots').innerText().then((t) => t.replace(/\s+/g, ' '), () => '')
    await until(async () => expected.test(await seen()), `${expected} in the debugger`).catch(async (e) => { throw new Error(`${e.message}: ${await seen()}`) })
  }
  await storage({ kind: 'tx', hash: h.added }, /count 7 written/)
  await storage({ kind: 'tx', hash: h.upgraded }, /implementation \(ERC-1967\).*written/)
  await storage({ kind: 'tx', hash: h.collided }, /target or owner/)
  await shot('proxy-debugger')
  step('the debugger names them, and shows where two contracts share a slot')

  // ---- the storage panel, now and then
  const sto = await open('storage')
  const pick = sto.getByLabel('Contract', { exact: true })
  const option = (address, name) => pick.locator('option').filter({ hasText: new RegExp(`${address.slice(0, 6)}.*as ${name}$`, 'i') })
  await until(async () => (await option(h.proxy, 'CountV2').count()) === 1, 'the proxy among the contracts')
  await pick.selectOption(await option(h.proxy, 'CountV2').getAttribute('value'))
  await sto.getByText(/A proxy: its storage is worked on by the code of CountV2/).waitFor()
  // The damage of the upgrade in plain sight: the old count is the owner now.
  await until(async () => /owner.*0x0*7\b/s.test(await flat(sto.locator('.sto-main'))) || /0x0{39}7/.test(await flat(sto.locator('.sto-main'))), 'the shifted value')
  await shot('proxy-storage')
  await sto.getByLabel('Block to read at').fill(String(h.before))
  await sto.getByText(new RegExp(`the code of CountV1 at .*, to which it pointed at block ${h.before}\\.`)).waitFor()
  await until(async () => /count.*7.*points/s.test(await flat(sto.locator('.sto-main'))), 'the old layout')
  assert.doesNotMatch(await flat(sto.locator('.sto-main')), /owner/)
  await shot('proxy-storage-before')
  await sto.getByRole('button', { name: 'Latest' }).click()
  await pick.selectOption(await option(h.via, 'CountV2').getAttribute('value'))
  await until(async () => /count.*9/s.test(await flat(sto.locator('.sto-main'))), 'behind a beacon')
  step('the storage panel follows the pointer, also back in time and through a beacon')

  await page.setViewportSize({ width: 700, height: 900 })
  await shot('proxy-narrow')
  await page.setViewportSize({ width: 1480, height: 920 })

  // ---- a test, whose contracts are on no node
  await inPage(() => window.studio.debug({ kind: 'test', name: 'test_Behind()', labels: {}, opts: { matchTest: '^test_Behind\\(\\)$', matchContract: '^ProxiesTest$', matchPath: 'test/Proxies.t.sol' } }))
  await d.getByText('not five').first().waitFor({ timeout: 60_000 })
  await d.getByRole('tab', { name: /Call frames/ }).click()
  // The second call to the proxy, which reads what the first one wrote.
  await d.locator('.dbg-frames li', { hasText: 'STATICCALL' }).first().getByRole('button').click()
  await d.getByRole('tab', { name: /^Storage/ }).click()
  await until(async () => /count 4 written/.test((await d.locator('.dbg-slots').innerText()).replace(/\s+/g, ' ')), 'the names in a test')
  step('the same in a test, which is on no node')
})
