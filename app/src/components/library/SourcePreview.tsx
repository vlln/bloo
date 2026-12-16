import { MarkdownText } from '@/components/chat/MarkdownText'
import { FadeImage } from '@/components/ui/fade-image'
import type { LibraryFile } from '@/lib/gateway'
import { libraryLocale, libraryMessages } from './library-text'

/** One library file, read-only: Markdown rendered, other text monospaced, images full size. */
export function SourcePreview({ file }: { file: LibraryFile }) {
  const words = libraryMessages[libraryLocale()]
  if (file.kind === 'text') {
    return /\.(md|markdown)$/i.test(file.absPath)
      ? <div className="text-[14px] leading-relaxed text-[var(--text-primary)]"><MarkdownText text={file.content} /></div>
      : <pre className="text-[12px] leading-relaxed font-mono text-[var(--text-primary)] whitespace-pre-wrap break-words">{file.content}</pre>
  }
  if (file.kind === 'image') {
    return <FadeImage src={file.dataUrl} alt={file.absPath.split('/').pop() ?? ''} className="max-w-full rounded-[var(--radius-control)] border border-[var(--border-hairline)]" />
  }
  return <div className="py-10 text-center text-[13px] text-[var(--text-secondary)]">{words.notPreviewable}</div>
}
