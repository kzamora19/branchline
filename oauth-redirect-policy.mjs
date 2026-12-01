// OAuth between live applications is deliberately disabled in the isolated R6 lab.
export function validatedPtgOAuthCallback() { throw Error("OAuth callback is disabled in R6 test mode."); }
