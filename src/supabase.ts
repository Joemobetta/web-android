import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL?.trim();
const key = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim();

/** True when the public Supabase settings were provided at build time. */
export const supabaseConfigured = Boolean(url && key);

// Public client settings, also used for direct range-free Storage downloads.
export const supabaseUrl = url || 'https://placeholder.supabase.co';
export const supabaseKey = key || 'placeholder-key';

export const supabase = createClient(
  supabaseUrl,
  supabaseKey,
  {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
    },
  },
);
