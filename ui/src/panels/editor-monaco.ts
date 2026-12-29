// A trimmed Monaco: the editing features and the four languages a Foundry project contains.
// Workers are same-origin Vite bundles, so this works under `script-src 'self'; worker-src 'self' blob:`.
import 'monaco-editor/editor/browser/coreCommands'
import 'monaco-editor/features/bracketMatching/register'
import 'monaco-editor/features/caretOperations/register'
import 'monaco-editor/features/clipboard/register'
import 'monaco-editor/features/codicon/register'
import 'monaco-editor/features/comment/register'
import 'monaco-editor/features/contextmenu/register'
import 'monaco-editor/features/find/register'
import 'monaco-editor/features/folding/register'
import 'monaco-editor/features/gotoError/register'
import 'monaco-editor/features/gotoLine/register'
import 'monaco-editor/features/hover/register'
import 'monaco-editor/features/indentation/register'
import 'monaco-editor/features/linesOperations/register'
import 'monaco-editor/features/multicursor/register'
import 'monaco-editor/features/suggest/register'
// The entry above loads only inline completions in this release; the list itself is here.
import 'monaco-editor/editor/contrib/suggest/browser/suggestController'
import 'monaco-editor/features/wordHighlighter/register'
import 'monaco-editor/features/wordOperations/register'
import 'monaco-editor/features/snippet/register'
import 'monaco-editor/features/toggleTabFocusMode/register'
import 'monaco-editor/features/rename/register'
import 'monaco-editor/features/referenceSearch/register'
import 'monaco-editor/features/quickOutline/register'
import 'monaco-editor/features/parameterHints/register'
import 'monaco-editor/features/gotoSymbol/register'
import 'monaco-editor/features/documentSymbols/register'
import 'monaco-editor/languages/features/json/register'
import * as monaco from 'monaco-editor/editor/editor.api'
import * as ini from 'monaco-editor/languages/definitions/ini/ini'
import * as markdown from 'monaco-editor/languages/definitions/markdown/markdown'
import * as solidity from 'monaco-editor/languages/definitions/solidity/solidity'
import EditorWorker from 'monaco-editor/editor/editor.worker?worker'
import JsonWorker from 'monaco-editor/languages/features/json/json.worker?worker'

export { monaco }

self.MonacoEnvironment = { getWorker: (_: string, label: string) => (label === 'json' ? new JsonWorker() : new EditorWorker()) }

// Grammars are imported directly: lazy chunks would leave a file unhighlighted if one failed to load.
for (const [id, grammar] of Object.entries({ sol: solidity, toml: ini, markdown })) {
  monaco.languages.register({ id })
  monaco.languages.setMonarchTokensProvider(id, grammar.language)
  monaco.languages.setLanguageConfiguration(id, grammar.conf)
}
// The stock grammar lists < and > as brackets, so every `=>` and comparison is flagged as unmatched.
const brackets: [string, string][] = [['{', '}'], ['[', ']'], ['(', ')']]
monaco.languages.setLanguageConfiguration('sol', { ...solidity.conf, brackets, colorizedBracketPairs: brackets })

export function languageFor(path: string): string {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase()
  return ({ sol: 'sol', toml: 'toml', json: 'json', md: 'markdown' } as Record<string, string>)[ext] ?? 'plaintext'
}

const css = getComputedStyle(document.documentElement)
const token = (name: string) => css.getPropertyValue(`--${name}`).trim()
const rule = (scope: string, name: string) => ({ token: scope, foreground: token(name).slice(1) })

monaco.editor.defineTheme('studio', {
  base: 'vs-dark',
  inherit: true,
  rules: [
    rule('comment', 'faint'),
    rule('keyword', 'blue-text'),
    rule('type', 'aqua-text'),
    rule('number', 'accent-text'),
    rule('string', 'yellow-text'),
    rule('string.key.json', 'blue-text'),
    rule('string.value.json', 'yellow-text'),
    rule('metatag', 'aqua-text'),
  ],
  colors: {
    'editor.background': token('surface'),
    'editor.foreground': token('text'),
    'editor.lineHighlightBackground': token('raised'),
    'editor.lineHighlightBorder': token('raised'),
    'editorLineNumber.foreground': token('faint'),
    'editorLineNumber.activeForeground': token('text'),
    'editorCursor.foreground': token('accent-text'),
    'editorIndentGuide.background1': token('line'),
    'editorIndentGuide.activeBackground1': token('line-strong'),
    'editorWidget.background': token('raised'),
    'editorWidget.border': token('line-strong'),
    'editorHoverWidget.background': token('raised'),
    'editorHoverWidget.border': token('line-strong'),
    'editorSuggestWidget.background': token('raised'),
    'quickInput.background': token('raised'),
    'peekViewEditor.background': token('bg'),
    'peekViewResult.background': token('raised'),
    'peekViewTitle.background': token('raised'),
    'peekView.border': token('line-strong'),
    'editorSuggestWidget.selectedBackground': token('hover'),
    'input.background': token('bg'),
    'menu.background': token('raised'),
    'menu.foreground': token('text'),
    focusBorder: token('s1'),
  },
})

export const fontFamily = token('mono')
// Glyph widths are cached on first paint, which can precede the web font.
void document.fonts.load(`13px ${fontFamily}`).then(() => monaco.editor.remeasureFonts())
