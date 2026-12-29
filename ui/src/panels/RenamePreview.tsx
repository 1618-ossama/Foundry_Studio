import { Button, Modal } from '../components/ui'
import type { RenameFile } from './editor-lsp'

export default function RenamePreview({ from, to, files, onClose, onApply }: { from: string; to: string; files: RenameFile[]; onClose: () => void; onApply: (save: boolean) => Promise<unknown> }) {
  const places = files.reduce((n, f) => n + f.edits.length, 0)
  return (
    <Modal
      title={`Rename ${from} to ${to}`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button title="Change the open buffers and leave them unsaved" onClick={() => onApply(false)}>Apply without saving</Button>
          <Button kind="primary" onClick={() => onApply(true)}>Apply and save</Button>
        </>
      }
    >
      <p>{places} {places === 1 ? 'place' : 'places'} in {files.length} {files.length === 1 ? 'file' : 'files'}. Each file can be undone with Ctrl+Z.</p>
      <div className="edt-rename">
        {files.map((f) => (
          <section key={f.path}>
            <h4 className="mono">{f.path}</h4>
            {f.lines.map((l) => (
              <div key={l.line} className="edt-change mono">
                <span className="muted">{l.line}</span>
                <del>{l.before}</del>
                <ins>{l.after}</ins>
              </div>
            ))}
          </section>
        ))}
      </div>
    </Modal>
  )
}
