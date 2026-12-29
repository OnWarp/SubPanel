import { Navigate, useParams, useSearchParams } from 'react-router-dom'

export function MyPlanDetailPage() {
  const { instanceId } = useParams()
  const [params] = useSearchParams()
  const search = new URLSearchParams(params)
  if (instanceId) search.set('subscription', instanceId)
  return <Navigate to={{ pathname: '/me/plans', search: search.toString() }} replace />
}
