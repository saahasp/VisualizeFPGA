// Lazy-loaded so the (large) Monaco bundle doesn't block the first paint of the circuit.
import Editor, { type EditorProps } from '@monaco-editor/react'
import './monacoSetup.ts'

export default function EditorPane(props: EditorProps) {
  return <Editor {...props} />
}
