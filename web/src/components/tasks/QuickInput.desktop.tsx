import { useState } from 'react'
import Button from '@/components/ui/Button'
import { fieldClass } from '@/components/ui/classes'
import Dialog from '@/components/ui/Dialog'
import { answerQuickInput, useQuickInput, type QuickAsk } from '@/lib/quickInput'

/** The desktop app asks for a name (a new branch's) in an ordinary dialog. Its lists are menus, so none come here. */
export default function QuickInputHost() {
  const ask = useQuickInput()
  // What was asked stays while the dialog fades out.
  const [last, setLast] = useState<QuickAsk | null>(ask)
  if (ask && ask !== last) setLast(ask)
  return (
    <Dialog open={!!ask} onClose={() => answerQuickInput(null)} title={last?.placeholder ?? ''} width="sm">
      {last && <NameForm key={last.placeholder} ask={last} />}
    </Dialog>
  )
}

function NameForm({ ask }: { ask: QuickAsk }) {
  const [text, setText] = useState(ask.value ?? '')
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (text.trim()) answerQuickInput(text.trim())
      }}
    >
      <input
        autoFocus
        value={text}
        onChange={(event) => setText(event.target.value)}
        aria-label={ask.placeholder}
        spellCheck={false}
        className={fieldClass('md', 'w-full')}
      />
      <div className="flex justify-end gap-2">
        <Button size="sm" onClick={() => answerQuickInput(null)}>
          Cancel
        </Button>
        <Button type="submit" size="sm" variant="primary" disabled={!text.trim()}>
          Continue
        </Button>
      </div>
    </form>
  )
}
