import axios from 'axios'

const api = axios.create({
  baseURL: process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000',
})

api.interceptors.request.use((config) => {
  const token = localStorage.getItem('token')
  if (token) {
    config.headers.Authorization = `Bearer ${token}`
  }
  return config
})

export default api

if (typeof window !== "undefined") {
  // Retire lead snapshots from previous versions, including on shared browsers.
  for (const key of Object.keys(sessionStorage)) {
    if (/^(dashLeads|dashSpends):/.test(key)) sessionStorage.removeItem(key)
  }
  window.addEventListener("storage", event => {
    if (event.storageArea === localStorage && (event.key === "token" || event.key === null)) {
      sessionStorage.removeItem("reminderPopupShown")
      window.location.replace(localStorage.getItem("token") ? "/" : "/login")
    }
  })
  window.addEventListener("pageshow", event => {
    if (event.persisted) window.location.reload()
  })
}
