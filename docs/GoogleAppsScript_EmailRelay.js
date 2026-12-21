/**
 * GOOGLE APPS SCRIPT EMAIL RELAY FOR ATTENDANCE TRACKING SYSTEM
 *
 * Why use this?
 * Render Free Tier blocks outbound SMTP ports (25, 465, 587).
 * Deploying this script as a Google Apps Script Web App lets your Render backend
 * send emails over HTTPS (port 443) directly from your Gmail account.
 *
 * Setup:
 * 1. Go to https://script.google.com/ -> New project
 * 2. Paste this code -> Save
 * 3. Replace RELAY_SECRET below with the exact CRON_SECRET from your Render env
 * 4. Click Deploy -> New deployment -> Web app
 *    - Execute as: Me (your Gmail account)
 *    - Who has access: Anyone
 * 5. Copy the Web App URL (https://script.google.com/macros/s/.../exec)
 * 6. In Render -> Environment Variables:
 *    - EMAIL_PROVIDER=apps_script
 *    - EMAIL_APPS_SCRIPT_URL=<copied Web App URL>
 *    - EMAIL_APPS_SCRIPT_SECRET=<same RELAY_SECRET>
 */

var RELAY_SECRET = 'replace-with-your-cron-secret';

function doPost(e) {
  try {
    var payload = JSON.parse(e.postData.contents || '{}');

    if (RELAY_SECRET && payload.secret !== RELAY_SECRET) {
      return ContentService.createTextOutput(
        JSON.stringify({ success: false, message: 'Unauthorized relay secret' })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    if (payload.action !== 'SEND_ATTENDANCE_EMAIL') {
      return ContentService.createTextOutput(
        JSON.stringify({ success: false, message: 'Unsupported action' })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    if (!payload.to || !payload.subject) {
      return ContentService.createTextOutput(
        JSON.stringify({ success: false, message: 'Missing recipient or subject' })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    var options = {
      name: payload.sender_name || 'College Attendance System',
      htmlBody: payload.html || undefined,
    };

    if (payload.reply_to) {
      options.replyTo = payload.reply_to;
    }

    GmailApp.sendEmail(
      payload.to,
      payload.subject,
      payload.text || 'Please view this attendance report in an HTML-capable email client.',
      options
    );

    return ContentService.createTextOutput(
      JSON.stringify({ success: true, message: 'Email delivered via Gmail Apps Script' })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ success: false, message: err.message || String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}
