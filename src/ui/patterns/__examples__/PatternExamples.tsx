import { useParams, useSearchParams } from 'react-router-dom'
import { DetailExample } from './DetailExample'
import { ListExample } from './ListExample'
import { SettingsExample } from './SettingsExample'

export default function PatternExamples() {
  const { pattern } = useParams()
  const [params] = useSearchParams()
  const scenario = params.get('state') ?? undefined
  if (pattern === 'list') return <ListExample key={scenario} scenario={scenario} />
  if (pattern === 'settings') return <SettingsExample key={scenario} scenario={scenario} />
  if (pattern === 'detail') return <DetailExample key={scenario} scenario={scenario} />
  return null
}
