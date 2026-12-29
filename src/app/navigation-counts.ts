import { createContext, useContext } from 'react'

type Destination = '/system/registration' | '/plans' | '/users'
export type NavigationCountSource = '/catalog/nodes' | '/plans' | '/users'
export type NavigationCounts = Partial<Record<Destination, number>>
export const NavigationCountContext = createContext<(to: NavigationCountSource, total: number) => void>(() => {})
export const useNavigationCount = () => useContext(NavigationCountContext)
