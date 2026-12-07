/* The setup discount, worded the same way on the welcome page, the setup form and the thank-you page.
   $50 off month 2 for finishing setup within 12 hours, $30 within 25 hours. /api/onboarding sends the three
   moments: first_until ($50 ends), second_public_until (when the $30 is said to end, 24 hours) and
   second_until (when it really ends, one hour later, the extension everyone gets). On a quarterly or yearly
   plan it comes off the next bill instead of month 2. */
window.bbCredit = function (d) {
  var c = (d && d.credit) || {};
  var monthly = !d || !d.billing_cycle || /^monthly$/i.test(String(d.billing_cycle).trim());
  var bill = monthly ? 'your second month' : 'your next bill';
  var TZ = 'America/New_York';
  var dayKey = function (ms) { return new Date(ms).toLocaleDateString('en-US', { timeZone: TZ }); };
  /* "9:42 PM ET today", "9:42 AM ET tomorrow" or the weekday when it is further out. */
  var clock = function (iso) {
    var ms = new Date(iso).getTime(), now = Date.now();
    var time = new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: TZ }) + ' ET';
    var day = dayKey(ms) === dayKey(now) ? 'today' : dayKey(ms) === dayKey(now + 86400000) ? 'tomorrow'
      : new Date(ms).toLocaleDateString('en-US', { weekday: 'long', timeZone: TZ });
    return time + ' ' + day;
  };
  var what = 'Finish your setup, including your texting details and adding me as a manager on your Google profile';
  if (c.earned) return { earned: c.earned, title: 'You earned $' + c.earned + ' off ' + bill, text: 'Everything is in, so it comes off automatically.' };
  var now = Date.now();
  var t = function (k) { return c[k] ? new Date(c[k]).getTime() : 0; };
  var first = t('first_until'), pub = t('second_public_until'), second = t('second_until');
  if (first && now <= first) {
    return { amount: 50, title: '$50 off ' + bill, text: what + ' by ' + clock(c.first_until) + ', and $50 comes off ' + bill + ' automatically. If it takes you until ' + clock(c.second_public_until) + ', it is $30.' };
  }
  if (pub && now <= pub) {
    return { amount: 30, title: '$30 off ' + bill, text: what + ' by ' + clock(c.second_public_until) + ', and $30 comes off ' + bill + ' automatically.' };
  }
  if (second && now <= second) {
    return { amount: 30, title: '$30 off ' + bill, text: 'The $30 window just closed, but everyone gets one more hour. ' + what + ' by ' + clock(c.second_until) + ', and $30 comes off ' + bill + ' automatically.' };
  }
  return null;
};
