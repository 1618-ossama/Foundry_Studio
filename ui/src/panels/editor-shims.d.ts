// Monaco ships no types for individual grammar modules.
interface MonacoGrammar {
  conf: import('monaco-editor/editor/editor.api').languages.LanguageConfiguration
  language: import('monaco-editor/editor/editor.api').languages.IMonarchLanguage
}
declare module 'monaco-editor/languages/definitions/ini/ini' {
  export const conf: MonacoGrammar['conf']
  export const language: MonacoGrammar['language']
}
declare module 'monaco-editor/languages/definitions/markdown/markdown' {
  export const conf: MonacoGrammar['conf']
  export const language: MonacoGrammar['language']
}
declare module 'monaco-editor/languages/definitions/solidity/solidity' {
  export const conf: MonacoGrammar['conf']
  export const language: MonacoGrammar['language']
}
declare module 'monaco-editor/editor/browser/config/tabFocus' {
  export const TabFocus: {
    getTabFocusMode(): boolean
    setTabFocusMode(on: boolean): void
    onDidChangeTabFocus(listener: (on: boolean) => void): { dispose(): void }
  }
}
