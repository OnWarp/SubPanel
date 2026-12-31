import { createContext, useContext } from 'react'

export type NavigationCountSource = '/admin/nodes' | '/admin/plans' | '/admin/users'
export type NavigationCounts = Partial<Record<string, number>>
export const NavigationCountContext = createContext<(to: NavigationCountSource, total: number) => void>(() => {})
export const useNavigationCount = () => useContext(NavigationCountContext)
