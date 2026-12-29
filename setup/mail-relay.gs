// NHCC Nets: sends login codes from the club Gmail.
// Paste this into a new Apps Script project (script.google.com) while signed in to the club Gmail.
// See SETUP.md for the four clicks to deploy it.
function doPost(e) {
  var d = JSON.parse(e.postData.contents);
  var key = PropertiesService.getScriptProperties().getProperty('MAIL_KEY');
  if (!key || d.secret !== key) return ContentService.createTextOutput('no');
  var to = String(d.to || '');
  if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(to)) return ContentService.createTextOutput('bad address');
  MailApp.sendEmail({
    to: to,
    subject: String(d.subject || 'NHCC Nets').slice(0, 120),
    body: String(d.text || '').slice(0, 2000),
    name: 'Newby Hall CC Nets'
  });
  return ContentService.createTextOutput('ok');
}
