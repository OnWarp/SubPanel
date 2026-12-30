import { createContext } from 'react'

export const PageHeaderSlots = createContext<{
  path: string
  mobileAdmin?: boolean
  breadcrumb: HTMLElement | null
  title: HTMLElement | null
  search: HTMLElement | null
  trailing: HTMLElement | null
  navigation: HTMLElement | null
  actions: HTMLElement | null
} | null>(null)
