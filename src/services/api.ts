import { Capacitor } from '@capacitor/core';
import { CapacitorHttp } from '@capacitor/core';
import { supabase } from '../lib/supabase'; // Adjusted path

// This is the single, robust function to call any Edge Function
export async function invokeFunction(functionName: string, payload: object = {}) {
  const platform = Capacitor.getPlatform();
  console.log(`[API Service] Invoking '${functionName}' on platform: '${platform}'`);

  // Get the current user's token for authenticated requests
  const { data: { session } } = await supabase.auth.getSession();
  const token = session?.access_token;

  // --- NATIVE MOBILE PLATFORM (Android/iOS) ---
  // Use Capacitor's native HTTP plugin to bypass CORS issues
  if (platform !== 'web') {
    try {
      const functionUrl = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/${functionName}`;

      const options = {
        url: functionUrl,
        headers: {
          'Content-Type': 'application/json',
          'apikey': import.meta.env.VITE_SUPABASE_ANON_KEY,
          'Authorization': `Bearer ${token}`
        },
        data: payload,
      };

      console.log('[API Service] Using CapacitorHttp.post with options:', { ...options, headers: { ...options.headers, Authorization: 'Bearer HIDDEN_TOKEN' }});
      const response = await CapacitorHttp.post(options);

      // The response body from CapacitorHttp is in `response.data`.
      // It might be a string, so we must ensure it's parsed to JSON if needed.
      const responseData = typeof response.data === 'string' ? JSON.parse(response.data) : response.data;

      console.log('[API Service] CapacitorHttp success. Parsed data:', responseData);
      // Return the data in the same { data, error } format as the JS SDK for consistency.
      return { data: responseData, error: null };

    } catch (e: any) {
      console.error('[API Service] CapacitorHttp request failed:', e);
      return { data: null, error: e };
    }
  } 
  // --- WEB PLATFORM ---
  // Use the standard Supabase JS SDK for web browsers
  else {
    try {
      console.log('[API Service] Using supabase.functions.invoke for web.');
      const { data, error } = await supabase.functions.invoke(functionName, {
        body: payload,
      });

      if (error) throw error;

      console.log('[API Service] supabase.functions.invoke success. Data:', data);
      return { data, error: null };

    } catch(e: any) {
       console.error('[API Service] supabase.functions.invoke failed:', e);
       return { data: null, error: e };
    }
  }
}