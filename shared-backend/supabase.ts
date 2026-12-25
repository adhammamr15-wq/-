/**
 * Optional Supabase configuration status helper (server-side only).
 * Never import or expose SUPABASE_SERVICE_ROLE_KEY in frontend or Android code.
 */
export interface SupabaseStatus {
  configured: boolean;
  hasUrl: boolean;
  hasAnonKey: boolean;
  hasServiceRoleKey: boolean;
  mode: 'local_json' | 'supabase_ready';
}

export function getSupabaseEnvStatus(): SupabaseStatus {
  const url = (process.env.SUPABASE_URL || '').trim();
  const anonKey = (process.env.SUPABASE_ANON_KEY || '').trim();
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

  const hasUrl = /^https:\/\/.+/i.test(url);
  const hasAnonKey = anonKey.length > 20;
  const hasServiceRoleKey = serviceRoleKey.length > 20;
  const configured = hasUrl && hasAnonKey && hasServiceRoleKey;

  return {
    configured,
    hasUrl,
    hasAnonKey,
    hasServiceRoleKey,
    mode: configured ? 'supabase_ready' : 'local_json',
  };
}
