/** Where a request comes from, for the session list, the login history and limits. */
export interface Client {
  ip: string;
  userAgent: string | null;
  /** The random cookie that marks a browser we have seen. */
  deviceToken: string | null;
}

export type SignInMethod = 'password' | 'google' | 'github';
