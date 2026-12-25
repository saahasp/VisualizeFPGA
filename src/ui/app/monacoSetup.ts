// Use the locally installed monaco-editor (no CDN), loading only the core editor, the editing
// features we want, and the SystemVerilog/Verilog grammar. Importing 'monaco-editor' directly would
// pull in every language plus the TS/CSS/HTML/JSON language services (~10 MB of extra build output).
import { loader } from '@monaco-editor/react'
import * as monaco from 'monaco-editor/editor/editor.api.js'
import 'monaco-editor/editor/browser/coreCommands.js'
import 'monaco-editor/editor/contrib/bracketMatching/browser/bracketMatching.js'
import 'monaco-editor/editor/contrib/clipboard/browser/clipboard.js'
import 'monaco-editor/editor/contrib/comment/browser/comment.js'
import 'monaco-editor/editor/contrib/contextmenu/browser/contextmenu.js'
import 'monaco-editor/editor/contrib/cursorUndo/browser/cursorUndo.js'
import 'monaco-editor/editor/contrib/find/browser/findController.js'
import 'monaco-editor/editor/contrib/folding/browser/folding.js'
import 'monaco-editor/editor/contrib/gotoError/browser/gotoError.js'
import 'monaco-editor/editor/contrib/hover/browser/hoverContribution.js'
import 'monaco-editor/editor/contrib/indentation/browser/indentation.js'
import 'monaco-editor/editor/contrib/linesOperations/browser/linesOperations.js'
import 'monaco-editor/editor/contrib/multicursor/browser/multicursor.js'
import 'monaco-editor/editor/contrib/wordHighlighter/browser/wordHighlighter.js'
import 'monaco-editor/editor/contrib/wordOperations/browser/wordOperations.js'
import 'monaco-editor/features/codicon/register.js'
import 'monaco-editor/languages/definitions/systemverilog/register.js'
import EditorWorker from 'monaco-editor/editor/editor.worker?worker'

self.MonacoEnvironment = { getWorker: () => new EditorWorker() }
loader.config({ monaco })

export { monaco }

// Phase 9: the testbench language (SPEC.md § Phase 9).
export const TB_LANGUAGE = 'fpga-testbench'
monaco.languages.register({ id: TB_LANGUAGE, extensions: ['.tb'] })
monaco.languages.setLanguageConfiguration(TB_LANGUAGE, { comments: { lineComment: '#' } })
monaco.languages.setMonarchTokensProvider(TB_LANGUAGE, {
  tokenizer: {
    root: [
      [/(#|\/\/).*$/, 'comment'],
      [/"[^"]*"?/, 'string'],
      [/\b(set|step|reset|check|expect)\b/, 'keyword'],
      [/\d+'[bB][01xX?_]+/, 'number'],
      [/\d+'[hH][0-9a-fA-FxX?_]+/, 'number'],
      [/\d+'[dD][0-9_]+/, 'number'],
      [/0[xX][0-9a-fA-FxX?_]+/, 'number.hex'],
      [/0[bB][01xX?_]+/, 'number'],
      [/-?\d[\d_]*/, 'number'],
      [/==|!=|=/, 'operator'],
      [/;/, 'delimiter'],
      [/[A-Za-z_][\w$]*/, 'identifier'],
    ],
  },
})

// Editor theme matching the design tokens in src/index.css. Monaco needs literal colours, so these mirror
// the token values (comments name the token). Defined at module load, i.e. before any editor mounts.
export const EDITOR_THEME = 'fpga-dark'
monaco.editor.defineTheme(EDITOR_THEME, {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: '', foreground: 'e6edf5' }, // --text-1
    { token: 'comment', foreground: '75879b', fontStyle: 'italic' }, // --text-3
    { token: 'keyword', foreground: '8ab8ff' }, // --accent-text
    { token: 'keyword.directive', foreground: 'f0a868' },
    { token: 'type', foreground: 'c4a5f5' }, // --sig-z, lighter
    { token: 'identifier', foreground: 'e6edf5' }, // --text-1
    { token: 'variable.predefined', foreground: '9cc7f5' }, // --info
    { token: 'number', foreground: 'f5c46b' }, // --warn, softened
    { token: 'number.hex', foreground: 'f5c46b' },
    { token: 'number.float', foreground: 'f5c46b' },
    { token: 'string', foreground: '7fe0a6' }, // --ok-text
    { token: 'string.include.identifier', foreground: '7fe0a6' },
    { token: 'operator', foreground: 'a9b8c9' }, // --text-2
    { token: 'delimiter', foreground: 'a9b8c9' },
  ],
  colors: {
    'editor.background': '#0c1117', // --bg-1
    'editor.foreground': '#e6edf5', // --text-1
    'editorGutter.background': '#0c1117',
    'editorLineNumber.foreground': '#526274', // --text-4
    'editorLineNumber.activeForeground': '#a9b8c9', // --text-2
    'editor.lineHighlightBackground': '#11171f', // --bg-2
    'editor.lineHighlightBorder': '#00000000',
    'editorCursor.foreground': '#5b9bff', // --accent-hover
    'editor.selectionBackground': '#3b82f64d', // --accent @ 30%
    'editor.inactiveSelectionBackground': '#3b82f626',
    'editor.selectionHighlightBackground': '#3b82f61f',
    'editor.wordHighlightBackground': '#3b82f61f',
    'editor.wordHighlightStrongBackground': '#3b82f62e',
    'editor.findMatchBackground': '#ffd16659', // --sig-highlight
    'editor.findMatchHighlightBackground': '#ffd16626',
    'editorBracketMatch.background': '#3b82f61f',
    'editorBracketMatch.border': '#46607c', // --line-4
    'editorIndentGuide.background1': '#1a232e', // --line-1
    'editorIndentGuide.activeBackground1': '#33445a', // --line-3
    'editorWhitespace.foreground': '#243040', // --line-2
    'editorError.foreground': '#ff5c6c', // --err
    'editorWarning.foreground': '#f5b942', // --warn
    'editorInfo.foreground': '#9cc7f5', // --info
    'editorOverviewRuler.border': '#00000000',
    'editorOverviewRuler.errorForeground': '#ff5c6c',
    'editorOverviewRuler.warningForeground': '#f5b942',
    'scrollbar.shadow': '#00000000',
    'scrollbarSlider.background': '#33445a80', // --line-3
    'scrollbarSlider.hoverBackground': '#46607ca0', // --line-4
    'scrollbarSlider.activeBackground': '#46607cc0',
    'editorWidget.background': '#11171f', // --bg-2
    'editorWidget.border': '#243040', // --line-2
    'editorHoverWidget.background': '#11171f',
    'editorHoverWidget.border': '#243040',
    'editorSuggestWidget.background': '#11171f',
    'editorSuggestWidget.border': '#243040',
    'editorSuggestWidget.selectedBackground': '#1c2632', // --bg-4
    'input.background': '#0c1117',
    'input.border': '#33445a',
    focusBorder: '#5b9bff8c', // --accent-ring
    'menu.background': '#11171f',
    'menu.border': '#243040',
    'menu.selectionBackground': '#1c2632',
    'widget.shadow': '#00000080',
    'editorStickyScroll.background': '#0c1117',
  },
})
