import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import { Camera, FileCode2, FileText, Globe, Loader2, Paperclip, Plus, X } from 'lucide-react'
import type { Ctx } from './App'
import { Menu, type Item } from './menus'
import { isTouch } from './interact'
import { api, fileUrl, type ChatFile } from './api'
import { t } from './i18n'

/* Files on a chat message: paste a screenshot (Ctrl V), drop files on the box, or pick them (on a tablet: the camera
   or the gallery too). Each is uploaded as soon as it is added, so Send only names them. A big picture is made
   smaller first: a screenshot reads as well at 2000 px, and the model takes at most about 5 MB a picture. */

export const MAX_FILES = 6
const MAX_SIDE = 2000
const SHRINK_OVER = 1_500_000
export const ACCEPT = 'image/*,application/pdf,text/*,.md,.csv,.json,.yaml,.yml,.toml,.py,.c,.h,.cpp,.hpp,.cc,.java,.kt,.go,.rs,.js,.ts,.tsx,.jsx,.css,.html,.sql,.sh,.s,.asm,.tex,.rb,.php,.swift,.cs,.lua,.hs,.zig'

export type Att = { key: string; name: string; kind: ChatFile['kind']; preview?: string; file?: ChatFile; err?: string }

const kindOf = (f: File): ChatFile['kind'] => f.type.startsWith('image/') ? 'image' : f.type === 'application/pdf' ? 'pdf' : 'text'

function b64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf)
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

/** A picture over the limits drawn again at most MAX_SIDE px on its long side, as JPEG (a PNG screenshot keeps PNG
 *  when that is still small enough: text stays sharp). Anything else is sent as it is. */
async function shrink(f: File): Promise<Blob> {
  if (!f.type.startsWith('image/') || f.type === 'image/gif') return f
  const bmp = await createImageBitmap(f).catch(() => null)
  if (!bmp) return f
  const big = Math.max(bmp.width, bmp.height)
  if (f.size <= SHRINK_OVER && big <= MAX_SIDE) { bmp.close(); return f }
  const k = Math.min(1, MAX_SIDE / big)
  const c = document.createElement('canvas')
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k)
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height)
  bmp.close()
  const as = (type: string, q?: number) => new Promise<Blob | null>((r) => c.toBlob(r, type, q))
  const png = f.type === 'image/png' ? await as('image/png') : null
  if (png && png.size <= SHRINK_OVER * 2) return png
  return (await as('image/jpeg', 0.88)) ?? f
}

export function useChatFiles(off: boolean) {
  const [atts, setAtts] = useState<Att[]>([])
  const live = useRef(atts)
  live.current = atts
  useEffect(() => () => live.current.forEach((a) => a.preview && URL.revokeObjectURL(a.preview)), [])

  const add = useCallback((list: FileList | File[] | null | undefined) => {
    if (off || !list) return
    const room = MAX_FILES - live.current.length
    const files = [...list].slice(0, Math.max(0, room))
    for (const f of files) {
      const key = Math.random().toString(36).slice(2)
      const kind = kindOf(f)
      const preview = kind === 'image' ? URL.createObjectURL(f) : undefined
      const name = f.name || (kind === 'image' ? t('Screenshot') + '.png' : 'file')
      setAtts((a) => [...a, { key, name, kind, preview }])
      ;(async () => {
        const blob = await shrink(f)
        const type = blob.type || f.type
        const named = type === 'image/jpeg' && !/\.jpe?g$/i.test(name) ? name.replace(/\.\w+$/, '') + '.jpg' : name
        return api.chatFile(named, type, b64(await blob.arrayBuffer()))
      })().then(
        (file) => setAtts((a) => a.map((x) => x.key === key ? { ...x, file, name: file.name } : x)),
        (e: unknown) => setAtts((a) => a.map((x) => x.key === key ? { ...x, err: e instanceof Error ? e.message : String(e) } : x)),
      )
    }
  }, [off])
  const remove = (key: string) => setAtts((a) => {
    const x = a.find((y) => y.key === key)
    if (x?.preview) URL.revokeObjectURL(x.preview)
    return a.filter((y) => y.key !== key)
  })
  const clear = () => setAtts((a) => { a.forEach((x) => x.preview && URL.revokeObjectURL(x.preview)); return [] })
  const busy = atts.some((a) => !a.file && !a.err)
  const ready = atts.filter((a) => a.file).map((a) => a.file!)
  return { atts, add, remove, clear, busy, ready, full: atts.length >= MAX_FILES }
}

/** The files waiting under the box, each with its progress, its error, and a way to take it off. */
export function AttTray({ atts, remove }: { atts: Att[]; remove: (key: string) => void }) {
  if (!atts.length) return null
  return (
    <div className="att-tray">
      {atts.map((a) => (
        <div key={a.key} className={'att' + (a.err ? ' bad' : '') + (a.file ? '' : ' up')} title={a.err ?? a.name}>
          {a.preview ? <img src={a.preview} alt="" /> : <span className="att-ic">{a.kind === 'pdf' ? <FileText size={16} strokeWidth={1.6} /> : <FileCode2 size={16} strokeWidth={1.6} />}</span>}
          {!a.preview && <span className="att-name">{a.name}</span>}
          {!a.file && !a.err && <span className="att-spin"><Loader2 size={14} strokeWidth={2} /></span>}
          <button type="button" className="att-x" onClick={() => remove(a.key)} aria-label={t('Remove {name}', { name: a.name })}><X size={12} strokeWidth={2.2} /></button>
        </div>
      ))}
    </div>
  )
}

async function screenshot(): Promise<File | null> {
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
  try {
    const v = document.createElement('video')
    v.muted = true
    v.srcObject = stream
    await v.play()
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    const c = document.createElement('canvas')
    c.width = v.videoWidth; c.height = v.videoHeight
    c.getContext('2d')!.drawImage(v, 0, 0)
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'))
    return blob && new File([blob], t('Screenshot') + '.png', { type: 'image/png' })
  } finally {
    stream.getTracks().forEach((x) => x.stop())
  }
}

/** The + beside the box: a menu to add files (Ctrl U), take a screenshot of a window or the screen, take a photo
 *  (on a phone or tablet), and turn web search on or off where the provider can search. */
export function PlusMenu({ add, disabled, pickRef, ctx }: {
  add: (f: FileList | File[] | null) => void; disabled?: boolean
  /** set to a function that opens the file picker (the composer's Ctrl U) */
  pickRef: MutableRefObject<(() => void) | null>; ctx: Ctx
}) {
  const btn = useRef<HTMLButtonElement>(null)
  const files = useRef<HTMLInputElement>(null)
  const photo = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [web, setWeb] = useState<{ pid: string; on: boolean } | null>(null)
  pickRef.current = disabled ? null : () => files.current?.click()
  useEffect(() => {
    if (!open) return
    api.ai().then((v) => {
      const p = v.providers.find((x) => x.id === v.primary) ?? v.providers.find((x) => x.primary)
      setWeb(p && p.web !== null ? { pid: p.id, on: !!p.web } : null)
    }).catch(() => setWeb(null))
  }, [open])
  const canShoot = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getDisplayMedia && !isTouch()
  const items: Item[] = [
    { label: t('Upload or add files'), icon: <Paperclip size={15} strokeWidth={1.7} />, value: <kbd className="plus-k">Ctrl U</kbd>, onSelect: () => files.current?.click() },
    ...(canShoot ? [{ label: t('Take a screenshot'), icon: <Camera size={15} strokeWidth={1.7} />, onSelect: () => {
      screenshot().then((f) => f && add([f])).catch((e: unknown) => {
        if (!(e instanceof DOMException && e.name === 'NotAllowedError')) ctx.notify(t('The screenshot couldn\'t be taken'))
      })
    } }] : []),
    ...(isTouch() ? [{ label: t('Take a photo'), icon: <Camera size={15} strokeWidth={1.7} />, onSelect: () => photo.current?.click() }] : []),
    ...(web ? [{ sep: true } as Item, { label: t('Web search'), icon: <Globe size={15} strokeWidth={1.7} />, checked: web.on, keep: true, onSelect: () => {
      const on = !web.on
      setWeb({ ...web, on })
      ctx.run(api.aiPut({ web: { [web.pid]: on } })).then((r) => { if (!r) setWeb({ ...web }) })
    } }] : []),
  ]
  return <>
    <button ref={btn} type="button" className={'cbar-plus' + (open ? ' open' : '')} disabled={disabled} onClick={() => setOpen((o) => !o)}
      aria-label={t('Add files and more')} aria-haspopup="menu" aria-expanded={open} title={t('Add files and more')}>
      <Plus size={16} strokeWidth={1.8} />
    </button>
    <Menu anchor={btn} open={open} onClose={() => setOpen(false)} items={items} label={t('Add files and more')} className="plus-menu" />
    <input ref={files} type="file" multiple accept={ACCEPT} hidden onChange={(e) => { add(e.target.files); e.target.value = '' }} />
    <input ref={photo} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { add(e.target.files); e.target.value = '' }} />
  </>
}

/** A sent message's files: pictures as thumbnails that open full size, the rest as named chips. */
export function MsgFiles({ files }: { files: ChatFile[] }) {
  return (
    <div className="msg-files">
      {files.map((f) => f.kind === 'image'
        ? <a key={f.id} href={fileUrl(f.id)} target="_blank" rel="noopener" className="msg-pic" title={f.name}><img src={fileUrl(f.id)} alt={f.name} loading="lazy" /></a>
        : <a key={f.id} href={fileUrl(f.id)} target="_blank" rel="noopener" className="msg-file" title={f.name}>
          {f.kind === 'pdf' ? <FileText size={14} strokeWidth={1.6} /> : <FileCode2 size={14} strokeWidth={1.6} />}<span>{f.name}</span></a>)}
    </div>
  )
}

/** The text a message with only files gets on the server ("📎 a.png, b.c"): not shown above its own files. */
export const onlyFiles = (m: { display: string; files?: ChatFile[] }) =>
  !!m.files?.length && m.display === '📎 ' + m.files.map((f) => f.name).join(', ')
