// The standalone gateway Worker now re-exports the merged implementation from
// the main Worker; the fetch behavior lives in worker/catalog/gateway.ts.
import { fetchThroughGateway } from '../worker/catalog/gateway.js'

export { fetchThroughGateway }

export default {
  fetch(request: Request) {
    return fetchThroughGateway(request)
  },
}
