const { createClient } = require("@supabase/supabase-js");

const supabaseUrl = (process.env.SUPABASE_URL || "https://lbafexslnhilrrfbgbfi.supabase.co").trim();
const supabaseKey = (
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_SERVICE_KEY ||
  process.env.SUPABASE_PUBLISHABLE_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  process.env.SUPABASE_KEY ||
  "sb_publishable_osNCCZWZcaFlz5J_BlgKZQ_hpzoziSc"
).trim();

const supabase = createClient(
    supabaseUrl,
    supabaseKey
);

module.exports = supabase;