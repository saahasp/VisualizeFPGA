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
