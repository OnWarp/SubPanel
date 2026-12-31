import { UserRound } from 'lucide-react'
import { useState } from 'react'

/** Identity text lives beside the image or on the enclosing menu trigger. */
export function Avatar({ src, size, className }: { src?: string; size: number; className?: string }) {
  const [failed, setFailed] = useState<string>()
  if (!src || src === failed) return <UserRound aria-hidden="true" size={size} className={className} />
  return <img src={src} width={size} height={size} alt="" className={className}
    referrerPolicy="no-referrer" onError={() => setFailed(src)} />
}
