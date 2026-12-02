/**
 * Ideathon 2026 registrations → Google Sheet.
 * Receives student registrations (individual or team), mentor registrations and organization (school) registrations from the
 * website (forms.js) and appends one row each to the "Teams", "Mentors" or "Organizations" tab of the spreadsheet this script is bound to,
 * and emails a confirmation to the address they gave (students, mentors and organizations are switched on separately below).
 * A student's email carries their own LMS login (user ID and password) for the Stage 1 aptitude test, which the LMS writes
 * into the LMS sheet shortly after they register; see "Student registration email" below.
 * Setup: see backend/SETUP.md.
 */
const TEAM_HEADERS = [
  'Registration ID', 'Submitted at', 'Registration type', 'Team Name', 'School Name', 'City', 'Category', 'Team size',
  'Captain / student name', 'Captain / student grade', 'Captain / student email',
  'Student 2 name', 'Student 2 grade', 'Student 2 email',
  'Student 3 name', 'Student 3 grade', 'Student 3 email',
  'Student 4 name', 'Student 4 grade', 'Student 4 email',
  'Student 5 name', 'Student 5 grade', 'Student 5 email',
  'Student 6 name', 'Student 6 grade', 'Student 6 email',
  'Contact Number',
  'Idea (one line)', 'Domain', 'Problem (optional)',
  'Mock test taken?', 'Mock test level', 'Mock test score', 'Mock test time', 'Added to LMS sheet', 'Organization ID'
];
// students who register through an organization's link are tagged with its ID, and counted on its row
const ORG_HEADERS = ['Organization ID', 'Submitted at', 'Type', 'Organization name', 'Board', 'City', 'Address', 'Pincode',
  'Head of organization', 'Coordinator name', 'Designation', 'Coordinator email', 'Coordinator mobile', 'Grades', 'Expected students',
  'Student registration link', 'Students registered', 'Email sent'];
const MENTOR_HEADERS = ['Registration ID', 'Submitted at', 'Full Name', 'Email', 'WhatsApp Number', 'Branch & Year', 'Can help with', 'Note', 'Profile file', 'Email sent'];
// uploaded mentor profiles (CV / resume) are saved in this Google Drive folder, created on first upload
const PROFILE_FOLDER = 'Ideathon 2026 Mentor Profiles';
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const FILE_TYPES = /\.(pdf|docx?|jpe?g|png)$/i;

// confirmation emails, switched on separately (publish a new version after changing).
// Students, mentors and organizations all get theirs. A student's email waits until their LMS password is in the LMS sheet.
const SEND_STUDENT_EMAILS = true;
const SEND_MENTOR_EMAILS = true;
// the organization's coordinator gets their students' registration link by email
const SEND_ORG_EMAILS = true;
// the website; an organization's student link is SITE_URL + 'register.html?org=ORG26-0001'
const SITE_URL = 'https://live.codevidhya.com/ideathon-2026/';
// the outreach kit (Google Drive folder with the Ideathon documents and material for schools), linked in the organization email
const ORG_RESOURCES_URL = 'https://drive.google.com/drive/folders/1eJOOo4Fox_gOXB8OFvEcMO1h_UEYj4Do?usp=sharing';
// emails go out from this address when the script runs under it, or when the script owner's Gmail
// has it added as a "Send mail as" address; otherwise they go from the owner's account with replies to it
const SEND_FROM = 'headoffice.codevidhya@codevidhya.com';

// the last day to take the Stage 1 aptitude test, as written in the student email
const TEST_DEADLINE = '7th December 2026';
// where students log in to the LMS with the user ID and password from their email
const LMS_LOGIN_URL = 'https://cvedu.codevidhya.com/';
// the emails' reply-to and contact address
const CONTACT_EMAIL = 'support@codevidhya.com';
const SIGN_OFF = 'Team MIIC × Codevidhya Ideathon 2026';

// every registered student (the individual, or each team member) is also added to the LMS sheet as Email | Name | Class;
// the LMS then fills in LMS Status and LMS Link there. Paste the link of that tab (with its #gid=...); blank = switched off.
const LMS_SHEET_URL = 'https://docs.google.com/spreadsheets/d/1Vh3GW6IfTiYdbB3_tl9_9Ni_xYLkuq_PTKGkq4Ozs6w/edit?gid=0#gid=0';
// the student registrations tab of this spreadsheet (the #gid in its link); without it, the "Teams" tab is used
const STUDENTS_TAB_GID = '1137941265';

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const data = JSON.parse(e.postData.contents);
    // spam bots: nothing is saved and no email goes out; the attempt is noted in the "Blocked" tab
    const spam = spamReason(data);
    if (spam) {
      logBlocked(data, spam.reason);
      if (spam.tell) return json({ ok: false, shown: true, error: spam.tell });
      return json({ ok: true, id: '' });
    }
    if (data.type === 'organization') return registerOrganization(lock, data);
    const isMentor = data.type === 'mentor';
    // a mentor form sent twice (the same email) is saved and emailed once
    if (isMentor && mentorRegistered(data.email)) return json({ ok: true, id: '' });
    // a student can register only once: an email that is already in the registrations is turned away, and nothing is saved
    if (!isMentor) {
      const taken = alreadyRegistered((data.members || []).map(function (m) { return m.email; }));
      if (taken.length) return json({ ok: false, duplicate: true, emails: taken, error: duplicateMessage(taken) });
    }
    const sheet = isMentor ? sheetFor('Mentors', MENTOR_HEADERS) : studentsTab();
    const id = (isMentor ? 'MEN' : 'IDT') + '26-' + String(sheet.getLastRow()).padStart(4, '0');
    sheet.appendRow(isMentor ? mentorRow(id, data) : teamRow(id, data));
    const row = sheet.getLastRow();
    // inside the lock, so two registrations at once can't add the same email twice
    if (!isMentor) {
      sheet.getRange(row, TEAM_HEADERS.indexOf('Added to LMS sheet') + 1).setValue(addToLmsSheet(data.members || []));
      countForOrganization((data.team || {}).orgId, (data.members || []).length);
      if (SEND_STUDENT_EMAILS) queueStudentEmails(id, data.members || []);
    }
    lock.releaseLock();
    if (isMentor && SEND_MENTOR_EMAILS) {
      // the last column records what happened, so a failed email is visible in the sheet
      sheet.getRange(row, MENTOR_HEADERS.length).setValue(sendMentorMail(id, data));
    }
    return json({ ok: true, id: id });
  } catch (err) {
    return json({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

// ---------- student registration email ----------
// Each student's email carries their own LMS login: the user ID and password the LMS writes into the LMS sheet's
// "Username" and "Password" columns shortly after we add the student there (no Username column: the user ID is their email).
// So on registration every student waits in the "Student emails" tab, and sendPendingStudentEmails sends the email as soon
// as their password appears. The tab shows each student's user ID and what happened to their email (never the password).
// Google runs a timed trigger at most once a minute, so each run keeps checking every FAST_CHECK_SECONDS while a student
// who registered in the last few minutes is still waiting: the email goes out within seconds of the login appearing.
const STUDENT_EMAIL_HEADERS = ['Registration ID', 'Queued at', 'Student name', 'Email', 'Class', 'LMS user ID', 'Email status', 'Sent at'];
const WAITING_FOR_LOGIN = 'Waiting for LMS login';
// rows queued by the earlier version of this script, which waited for a link
const OLD_WAITING = 'Waiting for LMS link';
const FAST_CHECK_SECONDS = 5;
// the trigger's running time is capped at this many minutes a day, well under Google's 6 hours a day of trigger time;
// after the cap, waiting students are still checked once a minute, just not every 5 seconds
const FAST_CHECK_MINUTES_PER_DAY = 240;
// a student whose login has not appeared after this long is marked for someone to check by hand
// (7 days, so students who register while the LMS is down still get their email once it is back)
const GIVE_UP_HOURS = 168;

function queueStudentEmails(id, members) {
  const sheet = sheetFor('Student emails', STUDENT_EMAIL_HEADERS);
  members.forEach(function (m) {
    const email = String(m.email || '').trim().toLowerCase();
    if (!email) return;
    sheet.appendRow([id, new Date(), clean(String(m.name || '').trim()), clean(email), m.class ? 'Class ' + clean(m.class) : '', '', WAITING_FOR_LOGIN, '']);
  });
}

// run every minute by the trigger from setupStudentEmailTrigger
function sendPendingStudentEmails() {
  if (!SEND_STUDENT_EMAILS) return;
  const props = PropertiesService.getScriptProperties();
  // a run that is still busy is not started a second time by the next minute's trigger
  if (Number(props.getProperty('studentMailBusyUntil') || 0) > Date.now()) return;
  props.setProperty('studentMailBusyUntil', String(Date.now() + 5 * 60 * 1000));
  const started = Date.now();
  try {
    while (sendWaitingStudentEmails() && Date.now() - started < 50 * 1000 && fastCheckAllowed(props)) {
      Utilities.sleep(FAST_CHECK_SECONDS * 1000);
    }
  } finally {
    addTriggerTime(props, Date.now() - started);
    props.deleteProperty('studentMailBusyUntil');
  }
}

// one pass: emails every waiting student whose login is now in the LMS sheet;
// returns how many students who registered in the last 5 minutes are still waiting for theirs
function sendWaitingStudentEmails() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Student emails');
  if (!sheet || sheet.getLastRow() < 2) return 0;
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, STUDENT_EMAIL_HEADERS.length).getValues();
  const at = name => STUDENT_EMAIL_HEADERS.indexOf(name);
  const waiting = [];
  rows.forEach(function (r, i) { const st = r[at('Email status')]; if (st === WAITING_FOR_LOGIN || st === OLD_WAITING) waiting.push(i); });
  if (!waiting.length) return 0;
  const logins = lmsLogins();
  // one email per address, even when a parent's email is shared by two students
  const emailed = {};
  rows.forEach(function (r) { if (/^Sent/.test(r[at('Email status')])) emailed[String(r[at('Email')]).toLowerCase()] = true; });
  const started = Date.now();
  let recent = 0;
  for (let k = 0; k < waiting.length; k++) {
    if (Date.now() - started > 4 * 60 * 1000) break; // the rest go in the next run, well within Google's 6-minute limit
    const i = waiting[k], r = rows[i], row = i + 2;
    const email = String(r[at('Email')]).trim().toLowerCase();
    if (emailed[email]) { sheet.getRange(row, at('Email status') + 1).setValue('Same email already sent'); continue; }
    const login = logins[email];
    if (!login) {
      const age = Date.now() - new Date(r[at('Queued at')]).getTime();
      if (age > GIVE_UP_HOURS * 3600 * 1000) sheet.getRange(row, at('Email status') + 1).setValue('No LMS login after ' + GIVE_UP_HOURS + ' hours: check the LMS sheet');
      else if (age < 5 * 60 * 1000) recent++;
      continue;
    }
    const status = sendStudentMail(email, login);
    sheet.getRange(row, at('LMS user ID') + 1, 1, 3).setValues([[clean(login.userId), status, new Date()]]);
    if (/^Sent/.test(status)) emailed[email] = true;
  }
  return recent;
}

// the trigger's running time today (India time), so the 5-second checks stop before Google's daily limit
function fastCheckAllowed(props) {
  const today = Utilities.formatDate(new Date(), 'Asia/Kolkata', 'yyyy-MM-dd');
  return props.getProperty('triggerTimeDay') !== today || Number(props.getProperty('triggerTimeMs') || 0) < FAST_CHECK_MINUTES_PER_DAY * 60 * 1000;
}
function addTriggerTime(props, ms) {
  const today = Utilities.formatDate(new Date(), 'Asia/Kolkata', 'yyyy-MM-dd');
  const used = props.getProperty('triggerTimeDay') === today ? Number(props.getProperty('triggerTimeMs') || 0) : 0;
  props.setProperties({ triggerTimeDay: today, triggerTimeMs: String(used + ms) });
}

// email → { userId, password, link } from the LMS sheet, for rows that have a password (columns found by their headers;
// without a Username column the user ID is the email). link is the student's direct sign-in link from the "LMS Link"
// column, behind the email's "Go to Dashboard" button; blank when the LMS has not written one.
function lmsLogins() {
  const out = {};
  if (!LMS_SHEET_URL) return out;
  const values = lmsSheet().getDataRange().getDisplayValues();
  const head = values[0].map(function (h) { return String(h).trim().toLowerCase(); });
  const find = names => names.map(function (n) { return head.indexOf(n); }).filter(function (i) { return i >= 0; })[0];
  const ce = head.indexOf('email');
  const cu = find(['username', 'user name', 'user id', 'userid', 'login id', 'login']);
  const cp = find(['password', 'pass', 'lms password']);
  const cl = find(['lms link', 'link', 'sso link', 'dashboard link']);
  if (ce < 0 || cp === undefined) return out;
  values.slice(1).forEach(function (r) {
    const email = String(r[ce]).trim().toLowerCase();
    const password = String(r[cp]).trim();
    if (!email || !password) return;
    const link = cl === undefined ? '' : String(r[cl]).trim();
    out[email] = { userId: cu === undefined ? email : (String(r[cu]).trim() || email), password: password,
      link: /^https:\/\/\S+$/.test(link) ? link : '' };
  });
  return out;
}

function sendStudentMail(to, login) {
  const deadlineDay = TEST_DEADLINE.replace(/\s+\d{4}$/, '');
  const subject = 'Registration confirmed: complete your Stage 1 Aptitude Test | MIIC × Codevidhya Ideathon';
  const p = text => '<p style="margin:0 0 12px">' + text + '</p>';
  const html = '<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.6;color:#1d2433;max-width:620px">' +
    p('Dear Participant,') +
    p('Thank you for registering for the <b>MIIC × Codevidhya Ideathon</b>!') +
    p('This email is to confirm that your registration has been successfully received. We’re excited to have you participate in this innovation-driven journey.') +
    p('To proceed further, please complete your <b>Stage 1 Aptitude Test</b> before <b>' + deadlineDay + '</b> to clear Stage 1 and move ahead in the selection process.') +
    '<p style="margin:18px 0 6px"><b>Aptitude Test Details:</b></p>' +
    p('Login here: <a href="' + LMS_LOGIN_URL + '">' + LMS_LOGIN_URL + '</a><br>User ID: <b>' + esc(login.userId) + '</b><br>' +
      (existingAccount(login.password)
        ? 'Password: <b>your existing Codevidhya LMS password</b> (this email already has an account on our LMS, so please use your old password)'
        : 'Password: <b>' + esc(login.password) + '</b>') +
      '<br>Deadline: <b>' + TEST_DEADLINE + '</b>') +
    // below the login details: "OR", then "Go to Dashboard", which opens the student's LMS dashboard directly through
    // their link from the LMS sheet. The blue is on the table cell (bgcolor), which Gmail keeps.
    (login.link ? '<p style="margin:0 0 8px"><b>OR</b></p>' +
      '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px"><tr>' +
      '<td bgcolor="#1a73e8" style="background-color:#1a73e8;border-radius:6px">' +
      '<a href="' + esc(login.link) + '" style="display:inline-block;padding:11px 24px;color:#ffffff;text-decoration:none;font-weight:bold;' +
      'font-family:Arial,sans-serif;font-size:15px;border-radius:6px">Go to Dashboard</a></td></tr></table>' : '') +
    p('Please ensure that you complete the test within the given deadline. Keep your user ID and password private.') +
    p('Thank you for being a part of the MIIC × Codevidhya Ideathon. For any queries reach out to <a href="mailto:' + CONTACT_EMAIL + '">' + CONTACT_EMAIL + '</a>.') +
    p('Best Regards,<br>Team Codevidhya<br>MIIC × Codevidhya Ideathon') + '</div>';
  const text = html.replace(/<a href="([^"]*)" style="[^"]*">([^<]*)<\/a>/g, '$2: $1').replace(/<a href="[^"]*">([^<]*)<\/a>/g, '$1').replace(/<\/p>|<\/table>/g, '\n\n').replace(/<br>/g, '\n').replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
  return deliver(to, subject, text, html);
}

// run once from the editor (Run ▶) after pasting: starts the every-minute run that watches for new students' LMS logins
// (every 5 seconds while someone is waiting) and sends their email; it only replaces its own trigger, never any other
function setupStudentEmailTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'sendPendingStudentEmails') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('sendPendingStudentEmails').timeBased().everyMinutes(1).create();
  Logger.log('Done: student emails are checked every minute, and every 5 seconds while a student is waiting for their login.');
}

// the LMS writes a note such as "(existing account)" in the Password column, not a password, when the email already had an account
function existingAccount(password) {
  return /^\(.*\)$/.test(String(password).trim()) || /existing/i.test(String(password));
}

// run once from the editor (Run ▶) to also email the students who registered while student emails were off:
// every registered student email that is not in the "Student emails" tab yet is added there as waiting for their LMS login,
// and goes out like a new registration's. Safe to run again: an email already in that tab is never added twice.
function queueEarlierStudents() {
  const queue = sheetFor('Student emails', STUDENT_EMAIL_HEADERS);
  const have = {};
  if (queue.getLastRow() > 1) queue.getRange(2, 4, queue.getLastRow() - 1, 1).getValues().forEach(function (r) { have[String(r[0]).trim().toLowerCase()] = true; });
  const rows = [];
  studentTabs().forEach(function (tab) {
    const values = tab.getDataRange().getDisplayValues();
    if (values.length < 2) return;
    const head = values[0].map(function (h) { return String(h).trim().toLowerCase(); });
    const people = studentColumns(head);
    const cid = head.indexOf('registration id');
    values.slice(1).forEach(function (r) {
      people.forEach(function (p) {
        const email = String(r[p.email]).trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || have[email]) return;
        have[email] = true;
        const grade = p.grade >= 0 ? String(r[p.grade]).trim() : '';
        rows.push([cid >= 0 ? r[cid] : '', new Date(), clean(p.name >= 0 ? String(r[p.name]).trim() : ''), clean(email),
          !grade ? '' : /^class\b/i.test(grade) ? clean(grade) : 'Class ' + clean(grade), '', WAITING_FOR_LOGIN, '']);
      });
    });
  });
  if (rows.length) queue.getRange(queue.getLastRow() + 1, 1, rows.length, STUDENT_EMAIL_HEADERS.length).setValues(rows);
  Logger.log('Added ' + rows.length + ' earlier students to the "Student emails" tab; each gets their email once their LMS password is in the LMS sheet.');
}

// run from the editor to see the student email in your own inbox, exactly as a student gets it: with your own LMS login
// and "Go to Dashboard" link when your email is in the LMS sheet, else with the first student in it that has a link
function testStudentMail() {
  const me = Session.getEffectiveUser().getEmail();
  const logins = lmsLogins();
  const withLink = Object.keys(logins).filter(function (e) { return logins[e].link; })[0];
  const login = (logins[me.toLowerCase()] && logins[me.toLowerCase()].link) ? logins[me.toLowerCase()] : logins[withLink];
  Logger.log(sendStudentMail(me, login || { userId: 'student@example.com', password: 'Sample@123', link: LMS_LOGIN_URL }));
}

// run from the editor to check the LMS sheet has what the student email needs
function checkLmsLogins() {
  const logins = lmsLogins();
  const n = Object.keys(logins).length;
  Logger.log(n ? n + ' students in the LMS sheet have a password, e.g. user ID ' + logins[Object.keys(logins)[0]].userId
    : 'No passwords found: the LMS sheet needs a "Password" column (and optionally "Username") filled in by the LMS.');
}

// mentor registration email; returns a short status for the sheet's "Email sent" column
function sendMentorMail(id, d) {
  const to = String(d.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return 'Not sent: invalid email';
  const name = String(d.name || 'there').trim().split(/\s+/)[0];
  const areas = list(d.areas) || 'Not specified';
  const subject = 'Thank you for registering as a mentor: MIIC × Codevidhya Ideathon 2026';
  const sections = [
    ['p', 'Hi ' + esc(name) + ','],
    ['p', 'Thank you for registering as an <b>MNIT Innovation Mentor</b> for the <b>MIIC × Codevidhya Ideathon 2026</b>! We’re really glad to have you with us.'],
    ['h', 'What you told us'],
    ['ul', ['Branch &amp; year: ' + esc(d.program || 'Not specified'), 'You can help with: ' + esc(areas), 'WhatsApp: ' + esc(d.phone || 'Not given')]],
    ['h', 'What happens next'],
    ['ol', [
      '<b>Team pairing:</b> After Round 2, we will pair you with a school team or individual (Grades 6-8/9-12) whose idea matches your strengths.',
      '<b>Orientation:</b> You will join a short online orientation by Codevidhya about the Ideathon and what is expected from mentors.',
      '<b>Mentor session (online, after Round 2):</b> A 1-hour session with your team/individual to help them sharpen their problem and solution, and to give feedback on their idea presentation (PPT) and pitch video.',
      '<b>Campus final (Round 3):</b> You will be with your team/individual assigned in person at MNIT on the final day and take responsibility for them on campus: welcome them and help them settle in, run a last practice of their pitch, make sure they are ready on time, and support them while they present to the judges.'
    ]],
    ['p', 'We will share your team/individual details, session dates and joining links on email and WhatsApp after Round 2.'],
    ['h', 'What you get'],
    ['ul', ['A certificate for your contribution, plus free goodies as a thank-you', 'Real leadership experience guiding a team from idea to pitch', 'Connections across MIIC, Codevidhya and partner schools']],
    ['p', 'If you have any questions or your availability changes, write to us at <b>' + CONTACT_EMAIL + '</b>.'],
    ['p', 'Thank you for helping young innovators turn a spark into something real!'],
    ['p', 'Warm Regards,<br>' + SIGN_OFF],
    ['small', 'Mentor registration ID: ' + id]
  ];
  const html = '<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.55;color:#1d2433;max-width:620px">' + sections.map(function (s) {
    if (s[0] === 'h') return '<p style="margin:18px 0 6px"><b>' + s[1] + '</b></p>';
    if (s[0] === 'ul' || s[0] === 'ol') return '<' + s[0] + ' style="margin:0 0 10px;padding-left:22px">' + s[1].map(function (li) { return '<li style="margin:3px 0">' + li + '</li>'; }).join('') + '</' + s[0] + '>';
    if (s[0] === 'small') return '<p style="margin-top:18px;font-size:12px;color:#5b6475">' + s[1] + '</p>';
    return '<p style="margin:0 0 10px">' + s[1] + '</p>';
  }).join('') + '</div>';
  const text = sections.map(function (s) {
    if (s[0] === 'ul') return s[1].map(function (li) { return '- ' + li; }).join('\n');
    if (s[0] === 'ol') return s[1].map(function (li, i) { return (i + 1) + '. ' + li; }).join('\n');
    return s[1];
  }).join('\n\n').replace(/<br>/g, '\n').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  return deliver(to, subject, text, html);
}

// sends from SEND_FROM when this account can; otherwise from the script owner's account with replies to SEND_FROM
function deliver(to, subject, text, html) {
  const opts = { name: SIGN_OFF, replyTo: CONTACT_EMAIL, htmlBody: html };
  try {
    const me = String(Session.getEffectiveUser().getEmail()).toLowerCase();
    const canSendAs = me === SEND_FROM || GmailApp.getAliases().map(function (a) { return a.toLowerCase(); }).indexOf(SEND_FROM) >= 0;
    if (canSendAs && me !== SEND_FROM) opts.from = SEND_FROM;
    GmailApp.sendEmail(to, subject, text, opts);
    return canSendAs ? 'Sent from ' + SEND_FROM : 'Sent from ' + me + ' (replies go to ' + CONTACT_EMAIL + ')';
  } catch (err) {
    return 'Not sent: ' + String(err).slice(0, 200);
  }
}

// run this once from the editor (Run ▶) after pasting: it asks for Gmail permission and sends a sample to you
function testMentorMail() {
  Logger.log(sendMentorMail('MEN26-TEST', { name: 'Test Mentor', email: Session.getEffectiveUser().getEmail(), program: 'B.Tech CSE, 3rd year', areas: ['Coding', 'AI / ML'], phone: '+91 9000000000' }));
}

function esc(v) {
  return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// adds the students to the LMS sheet, matching its columns by their headers; returns a short status for the Teams tab.
// An email that is already in the LMS sheet is skipped, since the LMS makes one login per email.
function addToLmsSheet(members) {
  if (!LMS_SHEET_URL) return 'Not set up';
  try {
    const lms = lmsTarget();
    if (lms.error) return 'Failed: ' + lms.error;
    const skipped = [];
    const added = members.filter(function (m) {
      const email = String(m.email || '').trim().toLowerCase();
      if (email && lms.has[email]) skipped.push(email);
      return lms.add(m.email, m.name, m.class);
    });
    lms.save();
    return 'Added ' + added.length + (skipped.length ? '; already there: ' + skipped.join(', ') : '');
  } catch (err) {
    return 'Failed: ' + String(err).slice(0, 200);
  }
}

// the LMS tab with its Email, Name and Class columns (found by their headers) and the emails already in it.
// add() queues a student whose email is new and returns true; save() writes the queued rows in one go.
function lmsTarget() {
  const sheet = lmsSheet();
  const head = sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), 1)).getValues()[0].map(function (h) { return String(h).trim().toLowerCase(); });
  const col = function (exact, test) {
    if (head.indexOf(exact) >= 0) return head.indexOf(exact);
    for (let i = 0; i < head.length; i++) if (test(head[i])) return i;
    return -1;
  };
  const ce = col('email', function (h) { return h.indexOf('email') >= 0; });
  const cn = col('name', function (h) { return h.indexOf('name') >= 0 && h.indexOf('user') < 0; });
  const cc = col('class', function (h) { return h.indexOf('class') >= 0 || h.indexOf('grade') >= 0; });
  if (ce < 0 || cn < 0 || cc < 0) return { error: 'the LMS sheet needs Email, Name and Class headers in row 1' };
  const last = sheet.getLastRow();
  const has = {};
  if (last > 1) sheet.getRange(2, ce + 1, last - 1, 1).getValues().forEach(function (r) { has[String(r[0]).trim().toLowerCase()] = true; });
  const rows = [];
  return {
    has: has,
    add: function (email, name, grade) {
      email = String(email || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || has[email]) return false;
      const out = head.map(function () { return ''; });
      out[ce] = clean(email);
      out[cn] = clean(String(name || '').trim());
      grade = String(grade || '').trim();
      out[cc] = !grade ? '' : /^class\b/i.test(grade) ? clean(grade) : 'Class ' + clean(grade);
      rows.push(out);
      has[email] = true;
      return true;
    },
    save: function () {
      if (rows.length) sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, head.length).setValues(rows);
      return rows.length;
    }
  };
}

// copies every registered student who is not in the LMS sheet yet, as Email | Name | Class N: all earlier registrations,
// and any that could not be added when they registered. It never adds an email twice, so it is safe to run any time;
// setupLmsSync makes it run by itself every 5 minutes.
function syncLmsSheet() {
  if (!LMS_SHEET_URL) return 'Not set up';
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return 'Busy: a registration is being saved; the next run picks it up';
  try {
    const lms = lmsTarget();
    if (lms.error) { Logger.log('Failed: ' + lms.error); return 'Failed: ' + lms.error; }
    let found = 0, added = 0;
    studentTabs().forEach(function (tab) {
      const values = tab.getDataRange().getDisplayValues();
      if (values.length < 2) return;
      const head = values[0].map(function (h) { return String(h).trim().toLowerCase(); });
      const people = studentColumns(head);
      const cs = head.indexOf('added to lms sheet');
      const status = [];
      values.slice(1).forEach(function (row, i) {
        let n = 0;
        people.forEach(function (p) {
          if (!String(row[p.email]).trim()) return;
          found++;
          if (lms.add(row[p.email], p.name >= 0 ? row[p.name] : '', p.grade >= 0 ? row[p.grade] : '')) n++;
        });
        added += n;
        status.push([n ? 'Added ' + n + ' by sync' : row[cs]]);
      });
      lms.save();
      // the registration's "Added to LMS sheet" cell shows the students this run copied
      if (cs >= 0 && status.some(function (s, i) { return s[0] !== values[i + 1][cs]; })) tab.getRange(2, cs + 1, status.length, 1).setValues(status);
    });
    const msg = 'Done: ' + found + ' student emails in the registrations, ' + added + ' newly added to the LMS sheet.';
    Logger.log(msg);
    return msg;
  } finally {
    lock.releaseLock();
  }
}

// run once from the editor (Run ▶) after pasting: copies everyone registered so far to the LMS sheet now,
// then keeps checking every 5 minutes
function setupLmsSync() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'syncLmsSheet') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('syncLmsSheet').timeBased().everyMinutes(5).create();
  syncLmsSheet();
}

// for each student in a registration tab: the columns of their email, name and grade. A team tab has
// "Captain / student email", "Student 2 email", ... with matching "… name" and "… grade" headers; a tab with a
// single email column uses its name and class/grade columns.
function studentColumns(head) {
  const emails = [];
  head.forEach(function (h, i) { if (/e-?mail/.test(h)) emails.push(i); });
  return emails.map(function (ce) {
    const prefix = head[ce].replace(/\s*e-?mail.*$/, '').trim();
    const named = function (words) {
      for (let w = 0; w < words.length; w++) if (head.indexOf((prefix + ' ' + words[w]).trim()) >= 0) return head.indexOf((prefix + ' ' + words[w]).trim());
      return -1;
    };
    const any = function (test) { for (let i = 0; i < head.length; i++) if (test(head[i])) return i; return -1; };
    let name = named(['name']), grade = named(['grade', 'class']);
    if (emails.length === 1) {
      if (name < 0) name = any(function (h) { return /name/.test(h) && !/user|team|school|organi/.test(h); });
      if (grade < 0) grade = any(function (h) { return /class|grade/.test(h); });
    }
    return { email: ce, name: name, grade: grade };
  });
}

// the tab students register into: the STUDENTS_TAB_GID tab when it has the registration columns, else "Teams"
function studentsTab() {
  const tab = SpreadsheetApp.getActiveSpreadsheet().getSheets().filter(function (t) { return String(t.getSheetId()) === STUDENTS_TAB_GID; })[0];
  const ok = tab && tab.getLastColumn() > 0 && tab.getRange(1, 1, 1, tab.getLastColumn()).getValues()[0].indexOf('Captain / student email') >= 0;
  return sheetFor(ok ? tab.getName() : 'Teams', TEAM_HEADERS);
}

// the tabs the sync reads students from: the STUDENTS_TAB_GID tab, "Teams" and "Students", whichever exist
function studentTabs() {
  const tabs = [];
  SpreadsheetApp.getActiveSpreadsheet().getSheets().forEach(function (t) {
    if (String(t.getSheetId()) === STUDENTS_TAB_GID || t.getName() === 'Teams' || t.getName() === 'Students') tabs.push(t);
  });
  return tabs;
}

function lmsSheet() {
  const book = SpreadsheetApp.openByUrl(LMS_SHEET_URL);
  const gid = (LMS_SHEET_URL.match(/[#&?]gid=(\d+)/) || [])[1];
  const tab = gid && book.getSheets().filter(function (t) { return String(t.getSheetId()) === gid; })[0];
  return tab || book.getSheets()[0];
}

// run once from the editor (Run ▶) after pasting: asks for permission and shows which LMS tab and columns were found
function checkLmsSheet() {
  const sheet = lmsSheet();
  Logger.log('LMS tab: ' + sheet.getName() + ' | headers: ' + sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].join(' | ') + ' | rows: ' + sheet.getLastRow());
}

// ---------- organizations (schools, colleges, NGOs, learning centres) ----------
function registerOrganization(lock, d) {
  const sheet = sheetFor('Organizations', ORG_HEADERS);
  const id = 'ORG26-' + String(sheet.getLastRow()).padStart(4, '0');
  const link = SITE_URL + 'register.html?org=' + id;
  const c = d.coordinator || {};
  sheet.appendRow([id, new Date(), clean(d.orgType), clean(d.name), clean(d.board), clean(d.city), clean(d.address), clean(d.pincode),
    clean(d.head), clean(c.name), clean(c.designation), clean(String(c.email || '').toLowerCase()), clean(c.phone), list(d.grades), clean(d.expected),
    link, 0, '']);
  const row = sheet.getLastRow();
  lock.releaseLock();
  if (SEND_ORG_EMAILS) sheet.getRange(row, ORG_HEADERS.length).setValue(sendOrganizationMail(id, link, d));
  return json({ ok: true, id: id, link: link });
}

// adds a registration's students to its organization's "Students registered" count
function countForOrganization(orgId, students) {
  const id = String(orgId || '').trim().toUpperCase();
  if (!/^ORG26-\d{4}$/.test(id) || !students) return;
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Organizations');
  if (!sheet || sheet.getLastRow() < 2) return;
  const ids = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues();
  for (let i = 0; i < ids.length; i++) {
    if (String(ids[i][0]) !== id) continue;
    const cell = sheet.getRange(i + 2, ORG_HEADERS.indexOf('Students registered') + 1);
    cell.setValue((Number(cell.getValue()) || 0) + students);
    return;
  }
}

// the website looks up an organization's name and city (nothing else) when a student opens its link
function findOrganization(orgId) {
  const id = String(orgId || '').trim().toUpperCase();
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Organizations');
  if (!/^ORG26-\d{4}$/.test(id) || !sheet || sheet.getLastRow() < 2) return null;
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 6).getValues();
  for (let i = 0; i < rows.length; i++) {
    if (String(rows[i][0]) === id) return { id: id, type: String(rows[i][2]), name: String(rows[i][3]), city: String(rows[i][5]) };
  }
  return null;
}

function sendOrganizationMail(id, link, d) {
  const c = d.coordinator || {};
  const to = String(c.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return 'Not sent: invalid email';
  const name = String(c.name || '').trim();
  const org = String(d.name || 'your organization').trim();
  const a = url => '<a href="' + url + '">' + url + '</a>';
  const subject = org + ' is registered: MIIC × Codevidhya Ideathon 2026';
  // the email exactly as approved: each entry is a paragraph, lines inside one are joined with <br>
  const paragraphs = [
    'Dear ' + (name ? esc(name) : 'Sir/Ma’am') + ',',
    '<b>Greetings from Codevidhya!</b>',
    'Thank you for registering <b>' + esc(org) + '</b> for the <b>MIIC × Codevidhya Ideathon 2026</b> a school innovation challenge we are organising with the MNIT Innovation &amp; Incubation Centre (MIIC), MNIT Jaipur. Your Organization ID is ' + id + '.',
    'The Ideathon asks students to spot a real-world problem, build a solution around it and pitch it the way a startup would. Students learn problem-solving, teamwork and presentation skills that go beyond the classroom.',
    '<b>Programme at a glance</b>',
    [
      '<b>Who can take part:</b> Students of Grades 6–8 (Junior) and 9–12 (Senior), on their own or in teams of up to 6',
      '<b>Themes:</b> Healthcare, Rural Development, Education, Sustainability, and Innovation for Good',
      '<b>Round 1 (online):</b> An aptitude test that checks how students reason and come up with ideas',
      '<b>Round 2 (online):</b> Shortlisted teams develop their idea and submit an idea Presentation with an explanatory video.',
      '<b>Round 3 (MNIT campus):</b> Up to 20 finalist teams pitch live to a jury at MNIT Jaipur',
      'Fee: Registration and participation are completely free at every stage'
    ].join('<br>'),
    '<b>What students gain</b>',
    [
      '-A participation certificate for every student.',
      '-Mentorship from MNIT student innovators.',
      '-A structured mentorship and incubation track with winning prize for the winning team.',
      '-The experience of presenting their ideas at one of India’s leading technical institutes'
    ].join('<br>'),
    'Your students’ registration link:',
    a(link),
    'Please share this link with your students and their parents. Every student who registers through it is counted under ' + esc(org) + ', and your organisation’s name and city are filled in for them. Registration takes about 5 minutes.',
    'We are sharing an outreach kit with you:<br>' + a(ORG_RESOURCES_URL),
    'We would be happy to walk you, your teachers or your students through the programme, in person or online. Just reply to this email and let us know a time that suits you.',
    'We look forward to seeing ' + esc(org) + '’s young innovators at the Ideathon.',
    'Warm regards,<br>Team MIIC × Codevidhya Ideathon 2026'
  ];
  const html = '<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.55;color:#1d2433;max-width:620px">' +
    paragraphs.map(function (p) { return '<p style="margin:0 0 12px">' + p + '</p>'; }).join('') + '</div>';
  const text = paragraphs.join('\n\n').replace(/<br>/g, '\n').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  return deliver(to, subject, text, html);
}

// run this from the editor (pick it in the function dropdown, then Run ▶) to send a sample organization email to yourself
function testOrganizationMail() {
  Logger.log(sendOrganizationMail('ORG26-TEST', SITE_URL + 'register.html?org=ORG26-TEST', {
    name: 'Sample Public School',
    coordinator: { name: 'Test Coordinator', email: Session.getEffectiveUser().getEmail() }
  }));
}

// opening the web app URL in a browser shows it is live; ?org=ORG26-0001 returns that organization's name and city
// ?emails=a@x.com,b@y.com returns which of those emails are already registered (yes/no only, no other details),
// so the registration form can stop a student on its first step
function doGet(e) {
  const orgId = e && e.parameter && e.parameter.org;
  if (orgId) {
    const org = findOrganization(orgId);
    return json(org ? { ok: true, org: org } : { ok: false, error: 'Organization not found' });
  }
  const emails = e && e.parameter && e.parameter.emails;
  if (emails) return json({ ok: true, registered: alreadyRegistered(String(emails).split(',').slice(0, 6)) });
  return json({ ok: true, service: 'Ideathon 2026 registrations' });
}

// ---------- one registration per student email ----------
// every student email in the registration tabs (any column whose header has "email" in it)
function registeredEmails() {
  const seen = {};
  studentTabs().forEach(function (tab) {
    const values = tab.getDataRange().getDisplayValues();
    if (values.length < 2) return;
    const head = values[0].map(function (h) { return String(h).trim().toLowerCase(); });
    studentColumns(head).forEach(function (p) {
      values.slice(1).forEach(function (r) {
        const email = String(r[p.email]).trim().toLowerCase();
        if (email) seen[email] = true;
      });
    });
  });
  return seen;
}

// the given emails that are already registered
function alreadyRegistered(emails) {
  const seen = registeredEmails();
  return emails.map(function (m) { return String(m || '').trim().toLowerCase(); }).filter(function (m, i, all) {
    return m && seen[m] && all.indexOf(m) === i;
  });
}

function duplicateMessage(taken) {
  return taken.join(', ') + (taken.length === 1 ? ' is' : ' are') + ' already registered for the Ideathon. Each student can register only once. ' +
    'To change your details, write to ' + CONTACT_EMAIL + '.';
}

// ---------- spam bots ----------
// Bots fill the website's forms with made-up names and random text (for example "bnkigWAANoUCoXNQDZRfPVc") and foreign
// numbers, so the script was saving them and emailing strangers. Each form now carries a hidden trap field that only a bot
// fills (_hp) and how long the form was open before it was sent (_t, in ms). A registration is turned away when:
//   - the trap field is filled, or the form was sent within MIN_FILL_MS of opening (or without _t: not sent from the website)
//   - the mobile number is not an Indian mobile (10 digits starting with 6–9); the person is told, so they can correct it
//   - a name, branch or note is random letters
// Nothing is saved and no email goes out; each attempt is noted in the "Blocked" tab, so a real person turned away can be found.
const MIN_FILL_MS = 5000;
const BLOCKED_HEADERS = ['Blocked at', 'Form', 'Reason', 'Name', 'Email', 'Phone'];

// { reason, tell } for a registration to turn away (tell: a message for the person), or null
function spamReason(d) {
  if (String(d._hp || '').trim()) return { reason: 'Hidden trap field filled' };
  if (d._t == null || d._t === '') return { reason: 'Not sent from the website form', tell: 'This page is out of date. Please refresh the page and submit again.' };
  if (Number(d._t) < MIN_FILL_MS) return { reason: 'Sent ' + Number(d._t) + ' ms after the page opened' };
  if (!indianMobile(formPhone(d))) {
    return { reason: 'Not an Indian mobile number: ' + formPhone(d), tell: 'Please enter a valid 10-digit Indian mobile number (starting with 6, 7, 8 or 9).' };
  }
  const odd = nameFields(d).filter(looksRandom)[0];
  if (odd) return { reason: 'Random text: ' + odd };
  return null;
}

function formPhone(d) {
  if (d.type === 'mentor') return d.phone;
  if (d.type === 'organization') return (d.coordinator || {}).phone;
  return (d.contact || {}).phone;
}

// 10 digits starting with 6–9, with or without +91 / 0 in front, and not one digit ten times
function indianMobile(v) {
  const digits = String(v || '').replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, '');
  return /^[6-9]\d{9}$/.test(digits) && !/^(\d)\1{9}$/.test(digits);
}

// the short fields a person types a name or a few words into (not ideas or addresses, which can hold product names)
function nameFields(d) {
  if (d.type === 'mentor') return [d.name, d.program, d.note];
  if (d.type === 'organization') return [d.name, d.head, (d.coordinator || {}).name, (d.coordinator || {}).designation];
  const t = d.team || {};
  return [t.name, t.school].concat((d.members || []).map(function (m) { return m && m.name; }));
}

// a word of 12+ letters that switches from small to capital letters 3+ times, like "bnkigWAANoUCoXNQDZRfPVc"
function looksRandom(v) {
  return String(v || '').split(/\s+/).some(function (word) {
    return /^[A-Za-z]{12,}$/.test(word) && (word.match(/[a-z](?=[A-Z])/g) || []).length >= 3;
  });
}

function logBlocked(d, reason) {
  try {
    const c = d.coordinator || {}, m = (d.members || [])[0] || {};
    sheetFor('Blocked', BLOCKED_HEADERS).appendRow([new Date(), clean(d.type), clean(reason),
      clean(d.name || c.name || m.name), clean(d.email || c.email || m.email), clean(formPhone(d))]);
  } catch (err) { /* the log is only for checking */ }
}

function mentorRegistered(email) {
  const e = String(email || '').trim().toLowerCase();
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Mentors');
  if (!e || !sheet || sheet.getLastRow() < 2) return false;
  const col = MENTOR_HEADERS.indexOf('Email') + 1;
  return sheet.getRange(2, col, sheet.getLastRow() - 1, 1).getValues().some(function (r) { return String(r[0]).trim().toLowerCase() === e; });
}

function teamRow(id, d) {
  const t = d.team || {}, c = d.contact || {}, i = d.idea || {}, mt = d.mockTest || {};
  const m = d.members || [];
  const member = n => [clean(m[n] && m[n].name), clean(m[n] && m[n].class), clean(m[n] && m[n].email)];
  return [
    id, new Date(), clean(d.registrationType || 'Team'), clean(t.name), clean(t.school), clean(t.city), clean(t.category), m.length,
    ...member(0), ...member(1), ...member(2), ...member(3), ...member(4), ...member(5),
    clean(c.phone),
    clean(i.pitch), clean(i.industry), clean(i.problem),
    mt.taken ? 'Yes' : 'No', mt.taken ? clean(mt.level) : '', mt.taken ? clean(mt.score + ' / ' + mt.total) : '', mt.taken ? clean(mt.time) : '',
    '', clean(String(t.orgId || '').toUpperCase())
  ];
}

function mentorRow(id, d) {
  return [id, new Date(), clean(d.name), clean(d.email), clean(d.phone), clean(d.program), list(d.areas), clean(d.note), saveProfile(id, d)];
}

// saves the optional CV / resume to Drive and returns its link (or a short reason it was skipped)
function saveProfile(id, d) {
  const f = d.profile;
  if (!f || !f.data) return '';
  if (!FILE_TYPES.test(String(f.name))) return 'Skipped: unsupported file type';
  const bytes = Utilities.base64Decode(f.data);
  if (bytes.length > MAX_FILE_BYTES) return 'Skipped: file over 5 MB';
  const folders = DriveApp.getFoldersByName(PROFILE_FOLDER);
  const folder = folders.hasNext() ? folders.next() : DriveApp.createFolder(PROFILE_FOLDER);
  const safeName = (id + ' - ' + String(d.name || 'mentor') + ' - ' + String(f.name)).replace(/[\\/:*?"<>|]/g, '_').slice(0, 150);
  const file = folder.createFile(Utilities.newBlob(bytes, String(f.type || 'application/octet-stream'), safeName));
  return file.getUrl();
}

function sheetFor(name, headers) {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = book.getSheetByName(name);
  if (!sheet) {
    sheet = book.insertSheet(name);
    sheet.appendRow(headers);
    sheet.setFrozenRows(1);
  }
  // when the form gains new questions, the header row is brought up to date
  const top = sheet.getRange(1, 1, 1, headers.length);
  if (top.getValues()[0].join('|') !== headers.join('|')) top.setValues([headers]);
  top.setFontWeight('bold').setBackground('#e3f0ff');
  return sheet;
}

// strip leading = + - @ so a typed answer can never run as a spreadsheet formula
function clean(v) {
  const s = v == null ? '' : String(v).slice(0, 2000);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}
function list(a) {
  return Array.isArray(a) ? clean(a.join(', ')) : clean(a);
}
function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
