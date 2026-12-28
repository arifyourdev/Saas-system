const name = 'last-organization';

/** Which organization to open first next time. Only a convenience: without it, people choose. */
export function rememberOrganization(orgId: string): void {
  try {
    localStorage.setItem(name, orgId);
  } catch {
    // Storage can be switched off or full.
  }
}

export function lastOrganization(): string | null {
  try {
    return localStorage.getItem(name);
  } catch {
    return null;
  }
}
