'use strict';

const PROFILE_KEY = 'dpb:traveller';
const MAX_TRAVELLERS = 4;
const TRAVELLER_FIELDS = ['firstName', 'lastName', 'gender', 'dob'];

// TODO: Update both consent translations and the HTML fallback once the real-price check trigger is settled.
const MESSAGES = {
  en: {
    title: 'Traveller Profile',
    intro: 'Save details for up to four travellers. All fields are required.',
    travellers: 'Travellers',
    traveller: 'Traveller {number}',
    travellerCount: '{count} of {max} travellers',
    travellerLimit: 'You can save up to four travellers.',
    addTraveller: 'Add Traveller',
    removeTraveller: 'Remove Traveller',
    removeTravellerLabel: 'Remove traveller {number}',
    firstName: 'First name',
    lastName: 'Last name',
    gender: 'Gender',
    chooseGender: 'Select gender',
    female: 'Female',
    male: 'Male',
    other: 'Other',
    preferNotToSay: 'Prefer not to say',
    dob: 'Date of birth',
    contact: 'Shared contact details',
    email: 'Email',
    phone: 'Phone number',
    consentHeading: 'Consent',
    consentStatement: "Dark Pattern Buster will fill these details into the airline's passenger form only when Dark Pattern Buster checks the real price for you. It never fills payment details and never pays. Your details stay in this browser.",
    consentChoice: 'I agree to save and use my details as described above.',
    save: 'Save Profile',
    deleteDetails: 'Delete My Details',
    deleteConfirmation: 'Remove the saved traveller profile from this browser?',
    cancel: 'Cancel',
    firstNameRequired: 'Enter a first name.',
    lastNameRequired: 'Enter a last name.',
    genderRequired: 'Select a gender option.',
    dobRequired: 'Enter a date of birth.',
    dobInvalid: 'Enter a valid date of birth.',
    dobFuture: 'Date of birth cannot be in the future.',
    emailRequired: 'Enter an email address.',
    emailInvalid: 'Enter a valid email address, such as name@example.com.',
    phoneRequired: 'Enter a phone number.',
    phoneInvalid: 'Enter a phone number with 7 to 15 digits. You can include a country code.',
    consentRequired: 'Check the consent box to save your details.',
    fixErrors: 'Review the highlighted fields before saving.',
    saved: 'Traveller profile saved on this browser.',
    deleted: 'Traveller profile deleted from this browser.',
    loadFailed: 'Your profile could not be loaded. Reload this tab to try again.',
    saveFailed: 'Your profile could not be saved. Please try again.',
    deleteFailed: 'Your profile could not be deleted. Please try again.'
  },
  hi: {
    title: 'यात्री प्रोफ़ाइल',
    intro: 'चार यात्रियों तक की जानकारी सहेजें। सभी फ़ील्ड भरना ज़रूरी है।',
    travellers: 'यात्री',
    traveller: 'यात्री {number}',
    travellerCount: '{max} में से {count} यात्री',
    travellerLimit: 'आप अधिकतम चार यात्रियों की जानकारी सहेज सकते हैं।',
    addTraveller: 'यात्री जोड़ें',
    removeTraveller: 'यात्री हटाएँ',
    removeTravellerLabel: 'यात्री {number} को हटाएँ',
    firstName: 'पहला नाम',
    lastName: 'उपनाम',
    gender: 'लिंग',
    chooseGender: 'लिंग चुनें',
    female: 'महिला',
    male: 'पुरुष',
    other: 'अन्य',
    preferNotToSay: 'बताना नहीं चाहते',
    dob: 'जन्मतिथि',
    contact: 'साझा संपर्क जानकारी',
    email: 'ईमेल',
    phone: 'फ़ोन नंबर',
    consentHeading: 'सहमति',
    consentStatement: 'Dark Pattern Buster यह जानकारी एयरलाइन के यात्री फ़ॉर्म में तभी भरेगा, जब वह आपके लिए असली कीमत की जाँच करेगा। यह कभी भुगतान की जानकारी नहीं भरता और कभी भुगतान नहीं करता। आपकी जानकारी इसी ब्राउज़र में रहती है।',
    consentChoice: 'मैं ऊपर बताए गए तरीके से अपनी जानकारी सहेजने और इस्तेमाल करने की सहमति देता हूँ।',
    save: 'प्रोफ़ाइल सहेजें',
    deleteDetails: 'मेरी जानकारी मिटाएँ',
    deleteConfirmation: 'क्या आप इस ब्राउज़र से सहेजी गई यात्री प्रोफ़ाइल मिटाना चाहते हैं?',
    cancel: 'रद्द करें',
    firstNameRequired: 'पहला नाम दर्ज करें।',
    lastNameRequired: 'उपनाम दर्ज करें।',
    genderRequired: 'लिंग का कोई विकल्प चुनें।',
    dobRequired: 'जन्मतिथि दर्ज करें।',
    dobInvalid: 'मान्य जन्मतिथि दर्ज करें।',
    dobFuture: 'जन्मतिथि आज के बाद की नहीं हो सकती।',
    emailRequired: 'ईमेल पता दर्ज करें।',
    emailInvalid: 'मान्य ईमेल पता दर्ज करें, जैसे name@example.com।',
    phoneRequired: 'फ़ोन नंबर दर्ज करें।',
    phoneInvalid: '7 से 15 अंकों का फ़ोन नंबर दर्ज करें। आप देश का कोड भी जोड़ सकते हैं।',
    consentRequired: 'अपनी जानकारी सहेजने के लिए सहमति वाले बॉक्स पर निशान लगाएँ।',
    fixErrors: 'सहेजने से पहले चिह्नित फ़ील्ड जाँचें।',
    saved: 'यात्री प्रोफ़ाइल इस ब्राउज़र में सहेज दी गई है।',
    deleted: 'यात्री प्रोफ़ाइल इस ब्राउज़र से मिटा दी गई है।',
    loadFailed: 'आपकी प्रोफ़ाइल लोड नहीं हो सकी। दोबारा कोशिश करने के लिए यह टैब रीफ़्रेश करें।',
    saveFailed: 'आपकी प्रोफ़ाइल सहेजी नहीं जा सकी। कृपया दोबारा कोशिश करें।',
    deleteFailed: 'आपकी प्रोफ़ाइल मिटाई नहीं जा सकी। कृपया दोबारा कोशिश करें।'
  }
};

const $ = (id) => document.getElementById(id);
const form = $('profile-form');
const editor = $('editor');
const travellerList = $('travellers');
const addButton = $('add-traveller');
const deleteButton = $('delete-profile');
const deleteDialog = $('delete-dialog');
const formStatus = $('form-status');
const email = $('email');
const phone = $('phone');
const consent = $('consent');
let language = 'en';
let nextTravellerId = 0;

function message(key, values = {}) {
  return MESSAGES[language][key].replace(/\{(\w+)\}/g, (_, name) => values[name]);
}

function translate(root) {
  root.querySelectorAll('[data-text]').forEach((element) => {
    element.textContent = message(element.dataset.text);
  });
}

function updateStatus(key = '', tone = '') {
  formStatus.dataset.message = key;
  formStatus.dataset.tone = tone;
  formStatus.textContent = key ? message(key) : '';
}

function updateTravellerControls() {
  const count = travellerList.children.length;
  $('traveller-count').textContent = message('travellerCount', { count, max: MAX_TRAVELLERS });
  addButton.disabled = count >= MAX_TRAVELLERS;
  $('traveller-limit').hidden = !addButton.disabled;
  Array.from(travellerList.children).forEach((card, index) => {
    const values = { number: index + 1 };
    card.querySelector('legend').textContent = message('traveller', values);
    const remove = card.querySelector('.remove');
    remove.hidden = count === 1;
    remove.setAttribute('aria-label', message('removeTravellerLabel', values));
  });
}

function applyLanguage(lang) {
  language = lang === 'hi' ? 'hi' : 'en';
  document.documentElement.lang = language;
  document.title = `${message('title')} | Dark Pattern Buster`;
  translate(document);
  form.querySelectorAll('.error[data-message]').forEach((error) => {
    error.textContent = message(error.dataset.message);
  });
  updateStatus(formStatus.dataset.message, formStatus.dataset.tone);
  updateTravellerControls();
}

function today() {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

function appendTraveller(details = {}) {
  const card = $('traveller-template').content.firstElementChild.cloneNode(true);
  const id = ++nextTravellerId;
  for (const key of TRAVELLER_FIELDS) {
    const field = card.querySelector(`[data-field="${key}"]`);
    const error = card.querySelector(`[data-error="${key}"]`);
    field.id = `traveller-${id}-${key}`;
    error.id = `${field.id}-error`;
    card.querySelector(`[data-label="${key}"]`).htmlFor = field.id;
    field.setAttribute('aria-describedby', error.id);
    if (typeof details?.[key] === 'string') {
      field.value = key === 'gender' ? details[key].trim().toLowerCase().replace(/\s+/g, '-') : details[key];
    }
  }
  card.querySelector('[data-field="dob"]').max = today();
  translate(card);
  travellerList.append(card);
  return card;
}

function showFieldError(field, key) {
  const error = $(`${field.id}-error`);
  if (key) {
    field.setAttribute('aria-invalid', 'true');
    error.dataset.message = key;
    error.textContent = message(key);
  } else {
    field.removeAttribute('aria-invalid');
    delete error.dataset.message;
    error.textContent = '';
  }
  error.hidden = !key;
}

function fieldError(field) {
  const value = field.value.trim();
  const key = field.dataset.field || field.id;
  if (key === 'consent') return field.checked ? '' : 'consentRequired';
  if (key === 'dob' && field.validity.badInput) return 'dobInvalid';
  if (!value) return `${key}Required`;

  if (key === 'email' && (field.validity.typeMismatch || !/@[^@]+\.[^@]+$/.test(value))) return 'emailInvalid';
  if (key === 'phone') {
    const digits = value.replace(/\D/g, '');
    const formattedPhone = /^\+?(?:\d|\(\d+\))(?:[\s.-]*(?:\d|\(\d+\)))*$/;
    if (digits.length < 7 || digits.length > 15 || !formattedPhone.test(value)) return 'phoneInvalid';
  }
  if (key === 'dob') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(field.valueAsNumber)) return 'dobInvalid';
    field.max = today();
    if (field.validity.rangeOverflow) return 'dobFuture';
  }
  return '';
}

function loadForm(profile) {
  travellerList.replaceChildren();
  const savedTravellers = Array.isArray(profile?.travellers) ? profile.travellers.slice(0, MAX_TRAVELLERS) : [];
  if (savedTravellers.length) savedTravellers.forEach(appendTraveller);
  else appendTraveller();
  email.value = typeof profile?.email === 'string' ? profile.email : '';
  phone.value = typeof profile?.phone === 'string' ? profile.phone : '';
  consent.checked = false;
  deleteButton.disabled = profile == null;
  form.querySelectorAll('[aria-invalid]').forEach((field) => showFieldError(field, ''));
  updateTravellerControls();
}

addButton.addEventListener('click', () => {
  if (travellerList.children.length >= MAX_TRAVELLERS) return;
  const card = appendTraveller();
  updateTravellerControls();
  card.querySelector('input').focus();
});

travellerList.addEventListener('click', (event) => {
  const button = event.target.closest('.remove');
  if (!button || travellerList.children.length <= 1) return;
  const card = button.closest('.traveller');
  const neighbor = card.nextElementSibling || card.previousElementSibling;
  card.remove();
  updateTravellerControls();
  if (formStatus.dataset.message === 'fixErrors' && !form.querySelector('[aria-invalid]')) updateStatus();
  neighbor.querySelector('input').focus();
});

form.addEventListener('input', (event) => {
  const field = event.target;
  if (field.hasAttribute('aria-invalid')) showFieldError(field, fieldError(field));
  if (formStatus.dataset.message !== 'fixErrors' || !form.querySelector('[aria-invalid]')) updateStatus();
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (editor.disabled) return;

  let firstInvalid;
  for (const field of form.querySelectorAll('input, select')) {
    const error = fieldError(field);
    showFieldError(field, error);
    if (error && !firstInvalid) firstInvalid = field;
  }
  if (firstInvalid) {
    updateStatus('fixErrors', 'error');
    firstInvalid.focus();
    return;
  }

  const travellers = Array.from(travellerList.children, (card) =>
    Object.fromEntries(TRAVELLER_FIELDS.map((key) => [key, card.querySelector(`[data-field="${key}"]`).value.trim()])));
  const profile = { travellers, email: email.value.trim(), phone: phone.value.trim(), consentAt: new Date().toISOString() };

  editor.disabled = true;
  try {
    await chrome.storage.local.set({ [PROFILE_KEY]: profile });
    deleteButton.disabled = false;
    consent.checked = false;
    updateStatus('saved', 'success');
  } catch {
    updateStatus('saveFailed', 'error');
  } finally {
    editor.disabled = false;
    form.querySelector('[type="submit"]').focus();
  }
});

deleteButton.addEventListener('click', () => {
  deleteDialog.returnValue = '';
  deleteDialog.showModal();
});

deleteDialog.addEventListener('close', async () => {
  if (deleteDialog.returnValue !== 'delete') return;
  editor.disabled = true;
  try {
    await chrome.storage.local.remove(PROFILE_KEY);
    loadForm();
    updateStatus('deleted', 'success');
  } catch {
    updateStatus('deleteFailed', 'error');
  } finally {
    editor.disabled = false;
    if (deleteButton.disabled) travellerList.querySelector('input').focus();
    else deleteButton.focus();
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) applyLanguage(changes.settings.newValue?.lang);
});

async function initialize() {
  try {
    const saved = await chrome.storage.local.get(['settings', PROFILE_KEY]);
    loadForm(saved[PROFILE_KEY]);
    applyLanguage(saved.settings?.lang);
    editor.disabled = false;
  } catch {
    updateStatus('loadFailed', 'error');
  }
}

initialize();
