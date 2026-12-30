export interface RecentProject {
  id: string
  file: File
}

// The file inputs and downloads do not provide a reusable path to the original.
function recentProjects(update?: (current: RecentProject[]) => RecentProject[]): Promise<RecentProject[]> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('lazentrix.recent-projects', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('projects')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const transaction = db.transaction('projects', update ? 'readwrite' : 'readonly')
      db.close()
      const projects = transaction.objectStore('projects')
      const read = projects.get('recent')
      let result: RecentProject[]
      read.onsuccess = () => {
        result = read.result ?? []
        if (update) {
          result = update(result)
          projects.put(result, 'recent')
        }
      }
      transaction.oncomplete = () => resolve(result)
      transaction.onabort = () => reject(transaction.error)
    }
  })
}

export function listRecentProjects() {
  return recentProjects()
}

export function withRecentProject(current: RecentProject[], file: File, plateIds: string[] = []) {
  // A tab reorder must not turn the same project into a second entry.
  const id = JSON.stringify([file.name, [...plateIds].sort()[0]])
  return [{ id, file }, ...current.filter(item => item.id !== id)].slice(0, 3)
}

export async function rememberProject(name: string, contents: Blob | string, plateIds?: string[]) {
  const file = new File([contents], name, { type: 'application/json' })
  return recentProjects(current => withRecentProject(current, file, plateIds))
}

export function removeRecentProject(id: string) {
  return recentProjects(current => current.filter(item => item.id !== id))
}
