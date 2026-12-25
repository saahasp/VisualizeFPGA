// Lazy-loaded so the (large) Monaco bundle doesn't block the first paint of the circuit.
import Editor, { type EditorProps } from '@monaco-editor/react'
import { EDITOR_THEME } from './monacoSetup.ts'

/** Look-and-feel defaults shared by both editors (the caller's options win). */
const BASE_OPTIONS: NonNullable<EditorProps['options']> = {
  fontFamily: "ui-monospace, 'SF Mono', 'JetBrains Mono', Menlo, Consolas, monospace", // --font-mono
  fontSize: 13,
  lineHeight: 20,
  fontLigatures: false,
  padding: { top: 8, bottom: 8 },
  lineNumbersMinChars: 3,
  lineDecorationsWidth: 10,
  renderLineHighlight: 'all',
  cursorBlinking: 'smooth',
  cursorSmoothCaretAnimation: 'on',
  cursorWidth: 2,
  smoothScrolling: true,
  overviewRulerBorder: false,
  hideCursorInOverviewRuler: true,
  guides: { indentation: true, highlightActiveIndentation: true },
  scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10, useShadows: false },
}

type OnMount = NonNullable<EditorProps['onMount']>

/**
 * Rainbow bracket colours clash with the theme (and paint begin/end/module in random colours). The model
 * is created before the editor sees its options, so switch it off on every model the editor shows.
 */
const plainBrackets = (editor: Parameters<OnMount>[0]) => {
  const off = () =>
    editor.getModel()?.updateOptions({
      bracketColorizationOptions: { enabled: false, independentColorPoolPerBracketType: false },
    })
  off()
  editor.onDidChangeModel(off)
}

export default function EditorPane({ theme, options, onMount, ...props }: EditorProps) {
  const mount: OnMount = (editor, monaco) => {
    plainBrackets(editor)
    onMount?.(editor, monaco)
  }
  return (
    <Editor
      {...props}
      theme={theme ?? EDITOR_THEME}
      options={{ ...BASE_OPTIONS, ...options }}
      onMount={mount}
    />
  )
}
