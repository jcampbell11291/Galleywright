// A small book to try the editor with before any folder is set up. It is kept
// in the app's own storage and made afresh only when it isn't there.
import { newChapter, newProject, newScene, type DocJSON } from '../core/model'
import type { Files } from './files'

export const SAMPLE = 'local:sample'

const p = (text: string, style = 'p'): DocJSON => ({ type: 'paragraph', attrs: { style }, content: text ? [{ type: 'text', text }] : [] })
const doc = (...content: DocJSON[]): DocJSON => ({ type: 'doc', content })

export async function makeSample(files: Files): Promise<void> {
  const data = newProject('The Night Desk', '')
  const scenes = [
    newScene(
      'The call',
      doc(
        p('Nobody steals a clock at three in the morning unless they are short of time.', 'epi'),
        p('The phone on the night desk rang twice and stopped, which was how the building let you know it was serious.'),
        p('Mara Venn put down her coffee and waited. On the third ring she picked up.'),
        p('“There’s a man in the reading room,” said the guard. “He says he’s been dead since Tuesday, and he’d like to make a statement.”')
      )
    ),
    newScene('The reading room', doc(p('He had taken the chair under the green lamp and folded his hands on the table, like someone who had been taught to wait.'), p('“You’ll want to write this down,” he said.'))),
    newScene('What the guard saw', doc(p('')))
  ]
  scenes[2].status = 'outline'
  scenes[2].synopsis = 'The guard walks Mara through the camera footage. The door never opens.'
  for (const s of scenes) data.scenes[s.id] = s
  data.project.binder = [newChapter('The Night Desk', scenes.slice(0, 2)), newChapter('', scenes.slice(2))]
  for (const s of scenes) await files.create(SAMPLE, `manuscript/${s.id}.json`, JSON.stringify(s, null, 1))
  // Last, so a book cut short in the making is never listed as one.
  await files.create(SAMPLE, 'project.json', JSON.stringify(data.project, null, 2))
}
