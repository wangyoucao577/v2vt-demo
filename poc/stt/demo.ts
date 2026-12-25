import { captionFrom, merge, type Row } from '../../src/core.ts'
import { SttStream } from './stream.ts'
import { Trial } from './task.ts'

const engine = document.querySelector('select')!
const start = document.querySelector<HTMLButtonElement>('#start')!
const stop = document.querySelector<HTMLButtonElement>('#stop')!
const step = document.querySelector<HTMLButtonElement>('#step')!
const state = document.querySelector('#state')!
const view = document.querySelector('#rows')!
const route = document.querySelector('#route')!
const scope = { run: 'offline', channel: 'sample', bot: 22, uid: 11, source: 'en-US', target: 'zh-CN' }
const preference = 'tingyi.offline.engine'
const samples = [
  { id: 1, zh: true, text: '图书馆今天开门。', final: true },
  { id: 1, zh: false, text: 'The library is', final: false },
  { id: 1, zh: false, text: 'The library is open today.', final: true },
  { id: 1, zh: false, text: 'The library is open today.', final: true },
  { id: 2, zh: false, text: 'Bring your card.', final: true },
  { id: 2, zh: true, text: '请带上借书证。', final: true },
]
let index = 0
let stream: SttStream | undefined
let trial: Trial | undefined
const legacy = new Map<string, Row>()

function render() {
  const ordered = [...(stream?.rows ?? legacy).values()].sort((a, b) => a.order - b.order)
  view.replaceChildren()
  for (const pair of ordered) {
    const row = document.createElement('div')
    row.className = 'row'
    for (const caption of [pair.original, pair.translation]) {
      const line = document.createElement(caption === pair.original ? 'span' : 'strong')
      line.textContent = caption?.text ?? '—'
      line.dataset.final = String(caption?.final ?? false)
      row.appendChild(line)
    }
    view.appendChild(row)
  }
}

function reset() {
  stream = undefined
  trial = undefined
  legacy.clear()
  view.textContent = '点击“开始演示”，查看双语字幕。'
  route.textContent = engine.value === 'stt' ? 'RTC DataStream · gzip JSON' : 'RTM · JSON'
  state.textContent = '就绪'
}
try {
  if (localStorage.getItem(preference) === 'stt') engine.value = 'stt'
} catch {
  /* File URLs can disable storage. */
}
reset()
engine.onchange = () => {
  reset()
  try {
    localStorage.setItem(preference, engine.value)
  } catch {
    /* Session only. */
  }
}

async function advance() {
  step.disabled = stop.disabled = true
  const { id, zh, text, final } = samples[index++]
  if (stream) {
    const common = {
      uid: scope.uid,
      sentenceId: id,
      offset: id * 2500,
      duration: 1800,
      textTs: id,
      isFinal: final,
    }
    const frame = zh
      ? {
          translation: {
            ...common,
            results: [{ language: scope.target, texts: [text], isFinal: final }],
          },
        }
      : { transcript: { ...common, language: scope.source, results: [{ text, isFinal: final }] } }
    const compressed = new Blob([JSON.stringify(frame)])
      .stream()
      .pipeThrough(new CompressionStream('gzip'))
    await stream.receive(
      scope.channel,
      scope.bot,
      new Uint8Array(await new Response(compressed).arrayBuffer()),
    )
  } else {
    const event = captionFrom({
      object: zh ? 'user.translation' : 'user.transcription',
      user_id: scope.uid,
      turn_id: id,
      text,
      final,
    })!
    legacy.set(event.key, merge(scope.run, legacy.get(event.key), event).row)
  }
  render()
  state.textContent = '消息 ' + index + ' / ' + samples.length
  step.disabled = index === samples.length
  stop.disabled = false
}
function fail() {
  state.textContent = '演示中断，请结束后重试'
  stop.disabled = false
}
start.onclick = async () => {
  start.disabled = engine.disabled = true
  reset()
  index = 0
  if (engine.value === 'stt') {
    let stopped = false
    const agent_id = 'fixture'
    trial = new Trial(scope, {
      join: async () => ({ agent_id, status: 'RUNNING' }),
      query: async () => ({ agent_id, status: stopped ? 'STOPPED' : 'RUNNING' }),
      leave: async () => {
        stopped = true
      },
      list: async () => [],
    })
    await trial.start()
    stream = new SttStream(scope)
  }
  await advance().catch(fail)
}
step.onclick = () => advance().catch(fail)
stop.onclick = async () => {
  step.disabled = stop.disabled = true
  stream?.close()
  if (trial && !(await trial.stop())) {
    state.textContent = '停止待确认'
    stop.disabled = false
    return
  }
  state.textContent = '已结束 · 模拟'
  start.disabled = engine.disabled = false
}
