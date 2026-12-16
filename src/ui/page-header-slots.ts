import { createContext } from 'react'

export const PageHeaderSlots = createContext<{ title: HTMLElement | null; actions: HTMLElement | null } | null>(null)

/** Desktop admin topbar already shows the current domain label; pages suppress a matching inline h1. */
export const AdminWorkspaceTitle = createContext<string | null>(null)
