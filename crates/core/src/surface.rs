//! The attack surface of the project's contracts, read from the compiler's AST: every function that
//! can be called from outside, who may call it, what it writes and whom it calls in turn.
//!
//! Bodies are followed the way they run: modifiers, internal calls, overrides and `super`, with
//! `msg.sender` and storage references traced into parameters. It is a reading aid and not a proof:
//! branches are taken as if all of them ran, in source order, and of assembly only the calls and
//! storage writes are seen.

use crate::artifacts::{is_dependency, Artifacts};
use crate::{Result, Studio};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};

/// AST nodes visited for one function. Real ones need a few thousand.
const BUDGET: usize = 200_000;

type Id = u64;
/// Declarations by AST id, which is unique within one compiler run.
type Index<'a> = HashMap<Id, &'a Value>;

struct Unit<'a> {
    build: &'a str,
    source: &'a str,
    ast: &'a Value,
}

fn kind(n: &Value) -> &str {
    n["nodeType"].as_str().unwrap_or("")
}
fn text<'a>(n: &'a Value, key: &str) -> &'a str {
    n[key].as_str().unwrap_or("")
}
fn list<'a>(n: &'a Value, key: &str) -> &'a [Value] {
    n[key].as_array().map_or(&[], Vec::as_slice)
}
fn type_id(n: &Value) -> &str {
    n["typeDescriptions"]["typeIdentifier"].as_str().unwrap_or("")
}
fn reference(n: &Value) -> Option<Id> {
    n["referencedDeclaration"].as_u64()
}

fn index<'a>(n: &'a Value, out: &mut Index<'a>) {
    match n {
        Value::Array(a) => a.iter().for_each(|x| index(x, out)),
        Value::Object(o) => {
            if matches!(kind(n), "ContractDefinition" | "FunctionDefinition" | "ModifierDefinition" | "VariableDeclaration") {
                if let Some(id) = n["id"].as_u64() {
                    out.insert(id, n);
                }
            }
            o.values().for_each(|v| index(v, out));
        }
        _ => {}
    }
}

/// What a name stands for inside one call.
#[derive(Clone, PartialEq, Debug)]
enum Known {
    /// Whoever called the contract.
    Sender,
    /// Something the caller chose, passed in from outside.
    Argument,
    /// Yes or no, depending on who called.
    Verdict,
    /// A reference into this state variable.
    Storage(String),
}
type Scope = HashMap<Id, Known>;

/// How a condition limits who may go on.
#[derive(Clone, Copy, PartialEq, PartialOrd)]
enum Guard {
    /// True of everybody, such as not being the zero address.
    Always,
    /// Anyone, if they name themselves.
    Own,
    /// The caller matters, but being somebody else is not always the end of it.
    Partly,
    /// The same as `Caller`, but by `tx.origin`.
    Origin,
    /// Only certain accounts.
    Caller,
}
impl Guard {
    fn name(self) -> &'static str {
        match self {
            Self::Always => "always",
            Self::Caller => "caller",
            Self::Origin => "origin",
            Self::Own => "own",
            Self::Partly => "partly",
        }
    }
}

/// File and line.
type Place = (String, u64);

#[derive(Default)]
struct Facts {
    guards: Vec<(String, Guard)>,
    writes: BTreeMap<String, Place>,
    late_writes: BTreeSet<String>,
    calls: Vec<Value>,
    flags: BTreeSet<&'static str>,
    /// An outside contract has had control.
    handed_over: bool,
}

struct Walk<'a> {
    index: &'a Index<'a>,
    /// Base contracts, most derived first: the order in which overrides are looked up.
    bases: Vec<Id>,
    files: &'a Files,
    facts: Facts,
    /// Where the project's own code entered a library: that is what its reader knows.
    site: Option<(String, String, Place)>,
    stack: Vec<Id>,
    loops: usize,
    /// Conditions that have to hold, or not, for this code to run.
    branches: usize,
    budget: usize,
}

const UNNAMED: &str = "storage this view cannot name";
const BY_ASSEMBLY: &str = "storage written in assembly";

/// Path and text of a source file, by the index source ranges use.
type Files = BTreeMap<u64, (String, String)>;

impl<'a> Walk<'a> {
    /// The text of a node on one line, and where it is.
    fn source(&self, n: &Value) -> (String, Place) {
        let mut at = text(n, "src").split(':').map(|p| p.parse::<usize>().unwrap_or(0));
        let (start, len, file) = (at.next().unwrap_or(0), at.next().unwrap_or(0), at.next().unwrap_or(usize::MAX));
        let Some((path, source)) = self.files.get(&(file as u64)) else { return Default::default() };
        let bytes = source.as_bytes();
        let slice = bytes.get(start..start + len).unwrap_or_default();
        let line = 1 + bytes.get(..start).unwrap_or_default().iter().filter(|b| **b == b'\n').count();
        (String::from_utf8_lossy(slice).split_whitespace().collect::<Vec<_>>().join(" "), (path.clone(), line as u64))
    }

    /// Where a reader of the project should look for this node.
    fn place(&self, n: &Value) -> Place {
        self.site.as_ref().map_or_else(|| self.source(n).1, |s| s.2.clone())
    }

    /// Chosen by whoever calls, so that comparing it with them keeps nobody out.
    fn is_argument(n: &Value, scope: &Scope) -> bool {
        match kind(n) {
            "Identifier" => reference(n).is_some_and(|id| scope.get(&id) == Some(&Known::Argument)),
            "MemberAccess" => Self::is_argument(&n["expression"], scope),
            "IndexAccess" => Self::is_argument(&n["baseExpression"], scope),
            "FunctionCall" if n["kind"] == "typeConversion" => {
                list(n, "arguments").first().is_some_and(|a| Self::is_argument(a, scope))
            }
            _ => false,
        }
    }

    fn is_zero(n: &Value) -> bool {
        match kind(n) {
            "Literal" => text(n, "value").trim_start_matches("0x").chars().all(|c| c == '0'),
            "FunctionCall" if n["kind"] == "typeConversion" => list(n, "arguments").first().is_some_and(Self::is_zero),
            _ => false,
        }
    }

    fn is_sender(n: &Value, scope: &Scope) -> bool {
        match kind(n) {
            "MemberAccess" => text(n, "memberName") == "sender" && text(&n["expression"], "name") == "msg",
            "Identifier" => reference(n).is_some_and(|id| scope.get(&id) == Some(&Known::Sender)),
            "FunctionCall" if n["kind"] == "typeConversion" => {
                list(n, "arguments").first().is_some_and(|a| Self::is_sender(a, scope))
            }
            // OpenZeppelin's name for it, overridden only to support relayers.
            "FunctionCall" => text(&n["expression"], "name") == "_msgSender",
            "TupleExpression" => list(n, "components").len() == 1 && Self::is_sender(&n["components"][0], scope),
            _ => false,
        }
    }

    fn is_origin(n: &Value) -> bool {
        kind(n) == "MemberAccess" && text(n, "memberName") == "origin" && text(&n["expression"], "name") == "tx"
    }

    /// The state variable an expression is part of.
    fn storage(&self, n: &Value, scope: &Scope) -> Option<String> {
        match kind(n) {
            "Identifier" => {
                let id = reference(n)?;
                if let Some(Known::Storage(name)) = scope.get(&id) {
                    return Some(name.clone());
                }
                let d = self.index.get(&id)?;
                if d["stateVariable"] == true {
                    return Some(text(d, "name").to_string());
                }
                (text(d, "storageLocation") == "storage").then(|| Self::struct_name(d))
            }
            "IndexAccess" | "IndexRangeAccess" => self.storage(&n["baseExpression"], scope),
            "MemberAccess" => self.storage(&n["expression"], scope),
            "TupleExpression" if list(n, "components").len() == 1 => self.storage(&n["components"][0], scope),
            // `push()` returns a reference to the new element.
            "FunctionCall" if text(&n["expression"], "memberName") == "push" => {
                self.storage(&n["expression"]["expression"], scope)
            }
            // `_getStorage().owner`, of any function that returns a reference.
            "FunctionCall" if type_id(n).ends_with("_storage_ptr") => Some(Self::struct_name(n)),
            _ => None,
        }
    }

    /// Upgradeable contracts keep their state in a struct at a fixed slot. Its type says what it is.
    fn struct_name(d: &Value) -> String {
        let ty = d["typeDescriptions"]["typeString"].as_str().unwrap_or("");
        let name = ty.strip_prefix("struct ").and_then(|t| t.split(' ').next()).and_then(|t| t.rsplit('.').next());
        name.map_or_else(|| UNNAMED.into(), String::from)
    }

    fn record(&mut self, name: String, at: Place) {
        if self.facts.handed_over {
            self.facts.late_writes.insert(name.clone());
        }
        self.facts.writes.entry(name).or_insert(at);
    }

    fn write(&mut self, n: &Value, scope: &Scope) {
        if kind(n) == "TupleExpression" {
            return list(n, "components").iter().for_each(|c| self.write(c, scope));
        }
        // Assigning to a local reference makes it point elsewhere and changes no storage.
        let local =
            kind(n) == "Identifier" && reference(n).and_then(|i| self.index.get(&i)).is_some_and(|d| d["stateVariable"] != true);
        if local {
            return;
        }
        let Some(name) = self.storage(n, scope) else { return };
        let at = self.place(n);
        self.record(name, at);
    }

    /// Does the condition let only certain callers in? `admits` says whether it holds for those who
    /// may go on, or for those who are turned away. Keeping single accounts out is no access control,
    /// and neither is a payment that happens to name the caller.
    fn by_caller(n: &Value, admits: bool, scope: &Scope) -> Option<Guard> {
        let who = |x: &Value| {
            if Self::is_origin(x) {
                Some(Guard::Origin)
            } else {
                Self::is_sender(x, scope).then_some(Guard::Caller)
            }
        };
        match kind(n) {
            "BinaryOperation" if text(n, "operator") == if admits { "==" } else { "!=" } => {
                let (l, r) = (&n["leftExpression"], &n["rightExpression"]);
                let (found, other) = match (who(l), who(r)) {
                    (Some(g), None) => (g, r),
                    (None, Some(g)) => (g, l),
                    // `msg.sender == tx.origin` keeps contracts out, not people.
                    _ => return None,
                };
                Some(match () {
                    _ if Self::is_zero(other) => Guard::Always,
                    _ if Self::is_argument(other, scope) => Guard::Own,
                    _ => found,
                })
            }
            "BinaryOperation" if matches!(text(n, "operator"), "&&" | "||") => {
                let side = |s: &str| Self::by_caller(&n[s], admits, scope);
                let (l, r) = (side("leftExpression"), side("rightExpression"));
                let stronger = |a: Guard, b: Guard| if a > b { a } else { b };
                // Every part has to let the caller in.
                if admits == (text(n, "operator") == "&&") {
                    return match (l, r) {
                        (Some(a), Some(b)) => Some(stronger(a, b)),
                        (a, b) => a.or(b),
                    };
                }
                // One part is enough, so one that has nothing to do with the caller opens it to others.
                match (l, r) {
                    (Some(Guard::Always), g) | (g, Some(Guard::Always)) if admits => g.and(Some(Guard::Always)),
                    (Some(Guard::Always), g) | (g, Some(Guard::Always)) => g,
                    (Some(a), Some(b)) => Some(if a < b { a } else { b }),
                    (None, None) => None,
                    _ => Some(Guard::Partly),
                }
            }
            "UnaryOperation" if text(n, "operator") == "!" => Self::by_caller(&n["subExpression"], !admits, scope),
            "TupleExpression" => list(n, "components").first().and_then(|c| Self::by_caller(c, admits, scope)),
            // `isAdmin[msg.sender]`, also nested.
            "IndexAccess" if admits && type_id(n) == "t_bool" => {
                let mut at = n;
                while kind(at) == "IndexAccess" {
                    if let Some(w) = who(&at["indexExpression"]) {
                        return Some(w);
                    }
                    at = &at["baseExpression"];
                }
                None
            }
            // `hasRole(ADMIN, msg.sender)`: a question, not an action.
            "FunctionCall" if admits && type_id(n) == "t_bool" => {
                let asks = ["_view$", "_pure$"].iter().any(|k| type_id(&n["expression"]).contains(k));
                asks.then(|| list(n, "arguments").iter().find_map(who)).flatten()
            }
            // The kept answer to such a question.
            "Identifier" if admits => {
                reference(n).and_then(|id| scope.get(&id)).filter(|k| **k == Known::Verdict).map(|_| Guard::Caller)
            }
            _ => None,
        }
    }

    fn guard(&mut self, condition: &Value, admits: bool, always: bool, scope: &Scope) {
        if let Some(found) = Self::by_caller(condition, admits, scope) {
            let certain = always && self.branches == 0;
            let g = (self.source(condition).0, if certain || found < Guard::Partly { found } else { Guard::Partly });
            if found != Guard::Always && !self.facts.guards.contains(&g) {
                self.facts.guards.push(g);
            }
        }
    }

    /// Somewhere in there is a revert.
    fn may_revert(n: &Value) -> bool {
        match n {
            Value::Array(a) => a.iter().any(Self::may_revert),
            Value::Object(o) => Self::is_revert(n) || o.values().any(Self::may_revert),
            _ => false,
        }
    }

    fn may_return(n: &Value) -> bool {
        match n {
            Value::Array(a) => a.iter().any(Self::may_return),
            Value::Object(o) => kind(n) == "Return" || o.values().any(Self::may_return),
            _ => false,
        }
    }

    fn is_revert(n: &Value) -> bool {
        kind(n) == "RevertStatement" || kind(n) == "FunctionCall" && text(&n["expression"], "name") == "revert"
    }

    /// Whoever gets there goes no further, whatever else is true.
    fn must_revert(n: &Value) -> bool {
        match kind(n) {
            "Block" | "UncheckedBlock" => list(n, "statements").iter().any(Self::must_revert),
            "IfStatement" => Self::must_revert(&n["trueBody"]) && Self::must_revert(&n["falseBody"]),
            "ExpressionStatement" => Self::is_revert(&n["expression"]),
            _ => Self::is_revert(n),
        }
    }

    /// Calls and storage writes made in assembly.
    fn assembly(&mut self, n: &Value) {
        match n {
            Value::Array(a) => a.iter().for_each(|x| self.assembly(x)),
            Value::Object(o) => {
                // Arguments first, as they are evaluated.
                o.values().filter(|v| v.is_object() || v.is_array()).for_each(|v| self.assembly(v));
                if kind(n) != "YulFunctionCall" {
                    return;
                }
                let argument = |i: usize| self.source(&n["arguments"][i]).0;
                let zero = |t: &str| t.trim_start_matches("0x").chars().all(|c| c == '0');
                match text(&n["functionName"], "name") {
                    "call" | "callcode" => self.outside("call", argument(1), "", !zero(&argument(2)), n),
                    "delegatecall" => self.outside("delegatecall", argument(1), "", false, n),
                    "staticcall" => self.outside("view", argument(1), "", false, n),
                    "create" | "create2" => self.outside("create", "new contract".into(), "", !zero(&argument(0)), n),
                    "sstore" => {
                        let at = self.place(n);
                        self.record(BY_ASSEMBLY.into(), at);
                    }
                    "selfdestruct" => drop(self.facts.flags.insert("selfdestruct")),
                    _ => {}
                }
            }
            _ => {}
        }
    }

    /// Control leaves the contract.
    fn outside(&mut self, how: &'static str, to: String, name: &str, value: bool, n: &Value) {
        // In a library, say what the project's own code asked for.
        let (to, name, (file, line)) = self.site.clone().unwrap_or_else(|| (to, name.to_string(), self.source(n).1));
        let found = json!({ "kind": how, "to": to, "name": name, "value": value, "file": file, "line": line });
        if !self.facts.calls.contains(&found) {
            self.facts.calls.push(found);
        }
        if self.loops > 0 && how != "create" {
            self.facts.flags.insert("callInLoop");
        }
        // `transfer` and `send` leave too little gas to come back.
        if matches!(how, "call" | "delegatecall" | "function") {
            self.facts.handed_over = true;
        }
    }

    fn call(&mut self, n: &Value, scope: &Scope) {
        let options = &n["expression"];
        let (callee, value) = if kind(options) == "FunctionCallOptions" {
            self.visit(&options["options"], scope);
            (&options["expression"], list(options, "names").iter().any(|x| x == "value"))
        } else {
            (options, false)
        };
        self.visit(&callee["expression"], scope);
        self.visit(&n["arguments"], scope);

        let ty = type_id(callee);
        let name = if kind(callee) == "MemberAccess" { text(callee, "memberName") } else { text(callee, "name") };
        if matches!(name, "require" | "assert") && ty.starts_with(&format!("t_function_{name}")) {
            return self.guard(&n["arguments"][0], true, true, scope);
        }
        match name {
            "push" | "pop" if ty.starts_with("t_function_array") => return self.write(&callee["expression"], scope),
            "ecrecover" => drop(self.facts.flags.insert("ecrecover")),
            "selfdestruct" => drop(self.facts.flags.insert("selfdestruct")),
            "encodePacked" => drop(self.facts.flags.insert("encodePacked")),
            _ => {}
        }
        let outside = match ty {
            t if t.starts_with("t_function_barecall") => Some("call"),
            t if t.starts_with("t_function_baredelegatecall") => Some("delegatecall"),
            t if t.starts_with("t_function_barestaticcall") => Some("staticcall"),
            t if t.starts_with("t_function_transfer") => Some("transfer"),
            t if t.starts_with("t_function_send") => Some("send"),
            t if t.starts_with("t_function_external_view") || t.starts_with("t_function_external_pure") => Some("view"),
            t if t.starts_with("t_function_external") => Some("function"),
            t if t.starts_with("t_function_creation") => Some("create"),
            _ => None,
        };
        if let Some(how) = outside {
            let to = self.source(if how == "create" { callee } else { &callee["expression"] }).0;
            let sends = value || matches!(how, "transfer" | "send");
            return self.outside(how, to, if matches!(how, "function" | "view") { name } else { "" }, sends, n);
        }
        let Some(target) =
            reference(callee).and_then(|id| self.index.get(&id)).copied().filter(|d| kind(d) == "FunctionDefinition")
        else {
            return;
        };
        let target = if kind(callee) == "Identifier" { self.overriding(target) } else { target };
        // `x.f(y)` with `using L for X` passes `x` as the first argument.
        let bound =
            kind(callee) == "MemberAccess" && list(&target["parameters"], "parameters").len() == list(n, "arguments").len() + 1;
        let mut args: Vec<&Value> = bound.then_some(&callee["expression"]).into_iter().collect();
        args.extend(list(n, "arguments"));
        let entering = self.site.is_none() && !is_dependency(&self.source(n).1 .0) && is_dependency(&self.source(target).1 .0);
        if entering {
            let to = if kind(callee) == "MemberAccess" { self.source(&callee["expression"]).0 } else { String::new() };
            self.site = Some((to, name.to_string(), self.source(n).1));
        }
        self.enter(target, &args, scope);
        if entering {
            self.site = None;
        }
    }

    /// The version of a virtual function or modifier that the contract being looked at has.
    fn overriding(&self, declared: &'a Value) -> &'a Value {
        let types = |f: &Value| list(&f["parameters"], "parameters").iter().map(|p| type_id(p).to_string()).collect::<Vec<_>>();
        let (name, params) = (text(declared, "name"), types(declared));
        let same =
            |f: &&Value| kind(f) == kind(declared) && text(f, "name") == name && types(f) == params && f["body"].is_object();
        self.bases.iter().filter_map(|b| self.index.get(b)).copied().flat_map(|c| list(c, "nodes")).find(same).unwrap_or(declared)
    }

    /// Runs a function or modifier with what is known about its arguments.
    fn enter(&mut self, f: &Value, args: &[&Value], outer: &Scope) {
        let Some(id) = f["id"].as_u64().filter(|id| !self.stack.contains(id)) else { return };
        let mut scope = Scope::new();
        for (p, a) in list(&f["parameters"], "parameters").iter().zip(args) {
            let Some(pid) = p["id"].as_u64() else { continue };
            if Self::is_sender(a, outer) {
                scope.insert(pid, Known::Sender);
            } else if let Some(s) = self.storage(a, outer).filter(|_| text(p, "storageLocation") == "storage") {
                scope.insert(pid, Known::Storage(s));
            } else if Self::is_argument(a, outer) {
                scope.insert(pid, Known::Argument);
            }
        }
        self.run(id, f, scope);
    }

    /// A function called from outside: every parameter is up to the caller.
    fn start(&mut self, f: &'a Value) {
        let params = list(&f["parameters"], "parameters").iter().filter_map(|p| p["id"].as_u64());
        let scope = params.map(|id| (id, Known::Argument)).collect();
        self.run(f["id"].as_u64().unwrap_or(0), f, scope);
    }

    fn run(&mut self, id: Id, f: &Value, mut scope: Scope) {
        let branches = self.branches;
        self.stack.push(id);
        // Modifiers run up to `_` first. What follows it runs last, but rarely matters here.
        for m in list(f, "modifiers") {
            if let Some(d) = reference(&m["modifierName"])
                .and_then(|i| self.index.get(&i))
                .copied()
                .filter(|d| kind(d) == "ModifierDefinition")
            {
                let d = self.overriding(d);
                self.enter(d, &list(m, "arguments").iter().collect::<Vec<_>>(), &scope);
            }
        }
        self.body(&f["body"], &mut scope);
        self.stack.pop();
        self.branches = branches;
    }

    fn body(&mut self, n: &Value, scope: &mut Scope) {
        match kind(n) {
            "Block" | "UncheckedBlock" => {
                if kind(n) == "UncheckedBlock" {
                    self.facts.flags.insert("unchecked");
                }
                list(n, "statements").iter().for_each(|s| self.body(s, scope));
            }
            "VariableDeclarationStatement" => {
                let init = &n["initialValue"];
                self.visit(init, scope);
                // `(bool allowed, uint32 delay) = canCall(msg.sender, …)`.
                if kind(init) == "FunctionCall" && list(init, "arguments").iter().any(|a| Self::is_sender(a, scope)) {
                    for d in list(n, "declarations").iter().filter(|d| type_id(d) == "t_bool") {
                        d["id"].as_u64().and_then(|id| scope.insert(id, Known::Verdict));
                    }
                }
                if let [d] = list(n, "declarations") {
                    let Some(id) = d["id"].as_u64() else { return };
                    if Self::is_sender(init, scope) {
                        scope.insert(id, Known::Sender);
                    } else if text(d, "storageLocation") == "storage" {
                        scope.insert(id, Known::Storage(self.storage(init, scope).unwrap_or_else(|| Self::struct_name(d))));
                    }
                }
            }
            "IfStatement" => {
                self.visit(&n["condition"], scope);
                let (yes, no) = (&n["trueBody"], &n["falseBody"]);
                if Self::must_revert(yes) {
                    self.guard(&n["condition"], false, true, scope);
                } else if Self::must_revert(no) {
                    self.guard(&n["condition"], true, true, scope);
                } else if Self::may_revert(yes) {
                    self.guard(&n["condition"], false, false, scope);
                }
                // `caller != address(0)` is no condition at all.
                let sure = Self::by_caller(&n["condition"], false, scope) == Some(Guard::Always);
                self.branches += usize::from(!sure);
                self.body(yes, scope);
                self.body(no, scope);
                self.branches -= usize::from(!sure);
                // What follows an early way out does not run for everyone. `run` takes this back.
                if [yes, no].into_iter().any(Self::may_return) {
                    self.branches += 1;
                }
            }
            "ForStatement" | "WhileStatement" | "DoWhileStatement" => {
                self.body(&n["initializationExpression"], scope);
                self.loops += 1;
                self.visit(&n["condition"], scope);
                self.body(&n["body"], scope);
                self.body(&n["loopExpression"], scope);
                self.loops -= 1;
            }
            "TryStatement" => {
                self.visit(&n["externalCall"], scope);
                list(n, "clauses").iter().for_each(|c| self.body(&c["block"], scope));
            }
            "ExpressionStatement" => self.visit(&n["expression"], scope),
            "InlineAssembly" => {
                self.facts.flags.insert("assembly");
                self.assembly(&n["AST"]);
            }
            "" => {}
            _ => self.visit(n, scope),
        }
    }

    /// Expressions, operands before the operation, as they are evaluated.
    fn visit(&mut self, n: &Value, scope: &Scope) {
        if self.budget == 0 {
            self.facts.flags.insert("incomplete");
            return;
        }
        self.budget -= 1;
        match n {
            Value::Array(a) => a.iter().for_each(|x| self.visit(x, scope)),
            Value::Object(o) => match kind(n) {
                "FunctionCall" => self.call(n, scope),
                "Assignment" => {
                    self.visit(&n["rightHandSide"], scope);
                    self.visit(&n["leftHandSide"], scope);
                    self.write(&n["leftHandSide"], scope);
                }
                "UnaryOperation" => {
                    self.visit(&n["subExpression"], scope);
                    if matches!(text(n, "operator"), "++" | "--" | "delete") {
                        self.write(&n["subExpression"], scope);
                    }
                }
                "MemberAccess" => {
                    match (text(&n["expression"], "name"), text(n, "memberName")) {
                        ("tx", "origin") => drop(self.facts.flags.insert("txOrigin")),
                        ("block", "timestamp") => drop(self.facts.flags.insert("timestamp")),
                        ("block", "prevrandao" | "difficulty" | "coinbase") => drop(self.facts.flags.insert("blockData")),
                        _ => {}
                    }
                    self.visit(&n["expression"], scope);
                }
                _ => {
                    if text(n, "operator") == "/" {
                        self.facts.flags.insert("division");
                    }
                    if text(n, "name") == "blockhash" {
                        self.facts.flags.insert("blockData");
                    }
                    o.values().filter(|v| v.is_object() || v.is_array()).for_each(|v| self.visit(v, scope));
                }
            },
            _ => {}
        }
    }
}

fn signature(f: &Value) -> String {
    let short = |t: &str| {
        let t = t.split(" storage ").next().unwrap_or(t);
        ["contract ", "struct ", "enum ", " memory", " calldata", " payable"].iter().fold(t.to_string(), |t, w| t.replace(w, ""))
    };
    let params: Vec<String> = list(&f["parameters"], "parameters")
        .iter()
        .map(|p| short(p["typeDescriptions"]["typeString"].as_str().unwrap_or("?")))
        .collect();
    let name = if text(f, "name").is_empty() { text(f, "kind") } else { text(f, "name") };
    format!("{name}({})", params.join(","))
}

/// `aside` are the folders of tests and scripts. Their helpers are not to be audited, and Forge rewrites
/// them before compiling, so that they could not be quoted, either.
fn surface(units: &[Unit], sources: &HashMap<&str, Files>, aside: &[PathBuf]) -> Vec<Value> {
    let mut indexes: HashMap<&str, Index> = HashMap::new();
    for u in units {
        index(u.ast, indexes.entry(u.build).or_default());
    }
    let empty = BTreeMap::new();
    let mut out = vec![];
    let tests = |s: &str| s.ends_with(".t.sol") || s.ends_with(".s.sol") || aside.iter().any(|d| Path::new(s).starts_with(d));
    for u in units.iter().filter(|u| !is_dependency(u.source) && !tests(u.source)) {
        let (index, files) = (&indexes[u.build], sources.get(u.build).unwrap_or(&empty));
        for c in list(u.ast, "nodes").iter().filter(|n| kind(n) == "ContractDefinition" && n["contractKind"] != "interface") {
            let bases: Vec<Id> = list(c, "linearizedBaseContracts").iter().filter_map(Value::as_u64).collect();
            let mut seen = BTreeSet::new();
            let mut entries = vec![];
            for base in bases.iter().filter_map(|b| index.get(b)) {
                for f in list(base, "nodes").iter().filter(|f| kind(f) == "FunctionDefinition") {
                    let callable = matches!(text(f, "visibility"), "external" | "public") && text(f, "kind") != "constructor";
                    // An override hides the function it replaces.
                    if !callable || !f["body"].is_object() || !seen.insert(signature(f)) {
                        continue;
                    }
                    let mut w = Walk {
                        index,
                        bases: bases.clone(),
                        files,
                        facts: Facts::default(),
                        site: None,
                        stack: vec![],
                        loops: 0,
                        branches: 0,
                        budget: BUDGET,
                    };
                    w.start(f);
                    let (file, line) = w.source(f).1;
                    let modifiers: Vec<_> = list(f, "modifiers").iter().map(|m| w.source(m).0).collect();
                    let facts = w.facts;
                    entries.push(json!({
                        "signature": signature(f), "kind": f["kind"], "mutability": f["stateMutability"], "file": file, "line": line,
                        "declaredIn": base["name"],
                        "modifiers": modifiers,
                        "guards": facts.guards.iter().map(|(t, g)| json!({ "text": t, "how": g.name() })).collect::<Vec<_>>(),
                        "writes": facts.writes.iter().map(|(n, (f, l))| json!({ "name": n, "file": f, "line": l })).collect::<Vec<_>>(),
                        "lateWrites": facts.late_writes, "calls": facts.calls, "flags": facts.flags,
                    }));
                }
            }
            let probe = Walk {
                index,
                bases: vec![],
                files,
                facts: Facts::default(),
                site: None,
                stack: vec![],
                loops: 0,
                branches: 0,
                budget: 0,
            };
            let line = probe.source(c).1 .1;
            out.push(json!({
                "id": format!("{}:{}", u.source, text(c, "name")), "name": c["name"], "file": u.source, "line": line,
                "kind": if c["abstract"] == true { json!("abstract") } else { c["contractKind"].clone() },
                "lines": lines(files, c), "entries": entries,
            }));
        }
    }
    out
}

/// Lines of code, without blank ones and comments of their own.
fn lines(files: &Files, c: &Value) -> usize {
    let mut at = text(c, "src").split(':').map(|p| p.parse::<usize>().unwrap_or(0));
    let (start, len, file) = (at.next().unwrap_or(0), at.next().unwrap_or(0), at.next().unwrap_or(0));
    let source = files.get(&(file as u64)).and_then(|(_, s)| s.as_bytes().get(start..start + len)).unwrap_or_default();
    let source = String::from_utf8_lossy(source);
    source
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with("//") && !l.starts_with('*') && !l.starts_with("/*"))
        .count()
}

impl Studio {
    pub(crate) fn audit_surface(&self) -> Result<Value> {
        let Artifacts { all, builds } = self.artifacts()?;
        // Every contract of a file carries the AST of the whole file.
        let mut seen = BTreeSet::new();
        let units: Vec<Unit> = all
            .iter()
            .filter(|a| seen.insert((a.build.as_str(), a.source.as_str())))
            .map(|a| Unit { build: &a.build, source: &a.source, ast: &a.json["ast"] })
            .collect();
        let sources: HashMap<&str, Files> = builds
            .iter()
            .map(|(build, info)| {
                let files = info["files"].as_object().into_iter().flatten().filter_map(|(id, path)| {
                    let path = path.as_str()?;
                    let full = self.resolve(path).ok()?;
                    let small = full.metadata().is_ok_and(|m| m.is_file() && m.len() < 4 << 20);
                    Some((id.parse().ok()?, (path.to_string(), small.then(|| std::fs::read_to_string(full).ok()).flatten()?)))
                });
                (build.as_str(), files.collect())
            })
            .collect();
        let cfg = self.forge_config().unwrap_or(Value::Null);
        let folder = |k: &str| PathBuf::from(cfg[k].as_str().unwrap_or(k));
        // Some projects keep tests and contracts in one folder.
        let aside: Vec<PathBuf> = ["test", "script"].map(folder).into_iter().filter(|d| !folder("src").starts_with(d)).collect();
        Ok(json!(surface(&units, &sources, &aside)))
    }
}
