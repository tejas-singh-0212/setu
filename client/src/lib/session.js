// Result of the once-per-page-load session check, shared by the route guard
// (components/RequireAuth.jsx) and the API client (lib/api.js).
//
// null = not checked yet · true = signed in · false = not signed in

let state = null

export const getSessionCheck = () => state
export const setSessionCheck = (value) => { state = Boolean(value) }
export const clearSessionCheck = () => { state = null }
