import { createContext, useContext } from 'react'

type Destination = '/catalog/nodes' | '/plans' | '/users'
export type NavigationCounts = Partial<Record<Destination, number>>
export const NavigationCountContext = createContext<(to: Destination, total: number) => void>(() => {})
export const useNavigationCount = () => useContext(NavigationCountContext)
