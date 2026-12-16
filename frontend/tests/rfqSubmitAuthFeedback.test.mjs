import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  toLocalDateTimeInput,
  serializeLocalDeadlineToIso,
} from '../src/utils/procurementDeadline.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rfqPagePath = path.resolve(__dirname, '../src/pages/RfqPage.jsx');

function extractSubmitShoppingListSource(source) {
  const start = source.indexOf('const submitShoppingList = async publish => {');
  assert.notEqual(start, -1, 'submitShoppingList must exist in RfqPage.jsx');
  const end = source.indexOf('\n  const closeShoppingRequest =', start);
  assert.notEqual(end, -1, 'Expected end marker after submitShoppingList');
  return source.slice(start, end).trim();
}

function buildMockedSubmitFn(fnSource, mocks) {
  const {
    token,
    buyerMode = 'SINGLE_BUYER',
    purchaseCadence = 'ONE_TIME',
    quoteDeadline = '2026-12-12T10:00',
    joinDeadline = '',
    shoppingList = [{ family_id: '1', quantity: '300', unit: 'kg', requirements: '', target_price_pkr: '250' }],
    familyChoices = [{ id: 1, name: 'Rice' }],
    deliveryArea = 'Johar Town, Lahore',
    openToSuppliers = true,
    requiredDeliveryDate = '',
    activeRequest = null,
    apiClient,
    toast,
    setShoppingError,
    setShoppingBusy,
    setActiveRequest,
    setShoppingList,
    setDeliveryArea,
    setQuoteDeadline,
    setTargetPricePkr,
    setRequiredDeliveryDate,
    setBuyerTab,
    refreshRequests,
  } = mocks;

  const factory = new Function(
    'deps',
    `
      const {
        token, buyerMode, purchaseCadence, quoteDeadline, joinDeadline,
        shoppingList, familyChoices, deliveryArea, openToSuppliers,
        requiredDeliveryDate, activeRequest, apiClient, toast,
        setShoppingError, setShoppingBusy, setActiveRequest,
        setShoppingList, setDeliveryArea, setQuoteDeadline,
        setTargetPricePkr, setRequiredDeliveryDate, setBuyerTab,
        refreshRequests, serializeLocalDeadlineToIso
      } = deps;
      const emptyItem = () => ({ family_id: '', quantity: '', unit: 'kg', requirements: '', target_price_pkr: '' });
      const encodeItemTargetNotes = () => '';
      const newRequestKey = () => 'buyer-test-idempotency-key';
      ${fnSource}
      return submitShoppingList;
    `
  );

  return factory({
    token,
    buyerMode,
    purchaseCadence,
    quoteDeadline,
    joinDeadline,
    shoppingList,
    familyChoices,
    deliveryArea,
    openToSuppliers,
    requiredDeliveryDate,
    activeRequest,
    apiClient,
    toast,
    setShoppingError,
    setShoppingBusy,
    setActiveRequest,
    setShoppingList,
    setDeliveryArea,
    setQuoteDeadline,
    setTargetPricePkr,
    setRequiredDeliveryDate,
    setBuyerTab,
    refreshRequests,
    serializeLocalDeadlineToIso,
  });
}

test('RfqPage.jsx preserves missing-token feedback fix and native datetime-local input', () => {
  const source = fs.readFileSync(rfqPagePath, 'utf8');
  const fnSource = extractSubmitShoppingListSource(source);
  assert.equal(/if\s*\(\s*!token\s*\)\s*return\s*;/.test(fnSource), false);
  assert.ok(fnSource.includes('setShoppingError(msg)'));
  assert.ok(fnSource.includes('toast.error(msg)'));
  assert.ok(source.includes('type="datetime-local"'));
});

test('toLocalDateTimeInput parses MySQL UTC DATETIME identically to ISO UTC Z string', () => {
  const fromIso = toLocalDateTimeInput('2026-12-12T05:00:00.000Z');
  const fromMysqlUtc = toLocalDateTimeInput('2026-12-12 05:00:00');
  assert.match(fromIso, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  assert.equal(fromMysqlUtc, fromIso);
  assert.equal(toLocalDateTimeInput(''), '');
  assert.equal(toLocalDateTimeInput(null), '');
  assert.equal(toLocalDateTimeInput('not-a-date'), '');
});

test('serializeLocalDeadlineToIso validates datetime-local values and produces explicit UTC ISO', () => {
  const iso = serializeLocalDeadlineToIso('2026-12-12T10:00');
  assert.ok(typeof iso === 'string' && /(Z|[+-]\d{2}:\d{2})$/i.test(iso));
  assert.equal(serializeLocalDeadlineToIso(''), null);
  assert.equal(serializeLocalDeadlineToIso(null), null);
  assert.throws(
    () => serializeLocalDeadlineToIso('invalid-date-format'),
    /Please enter a valid quotation closing date and time\./
  );
});

test('Missing token sets shoppingError, triggers toast.error with same message, and makes zero API calls', async () => {
  const source = fs.readFileSync(rfqPagePath, 'utf8');
  const fnSource = extractSubmitShoppingListSource(source);

  const errorStates = [];
  const toastErrors = [];
  const toastSuccesses = [];
  let apiCalls = 0;

  const submitShoppingList = buildMockedSubmitFn(fnSource, {
    token: null,
    apiClient: {
      request: async () => { apiCalls++; return { data: { data: { request: { id: 1 } } } }; },
      post: async () => { apiCalls++; return { data: { data: { request: { id: 1 } } } }; },
    },
    toast: {
      error: (m) => toastErrors.push(m),
      success: (m) => toastSuccesses.push(m),
    },
    setShoppingError: (m) => errorStates.push(m),
    setShoppingBusy: () => {},
    setActiveRequest: () => {},
    setShoppingList: () => {},
    setDeliveryArea: () => {},
    setQuoteDeadline: () => {},
    setTargetPricePkr: () => {},
    setRequiredDeliveryDate: () => {},
    setBuyerTab: () => {},
    refreshRequests: async () => {},
  });

  await submitShoppingList(true);

  assert.equal(apiCalls, 0);
  assert.equal(toastSuccesses.length, 0);
  assert.equal(errorStates.length, 1);
  assert.equal(toastErrors.length, 1);
  assert.equal(errorStates[0], toastErrors[0]);
});

test('Save Draft (mocked) allows empty deadline (sends null) and does not call /publish', async () => {
  const source = fs.readFileSync(rfqPagePath, 'utf8');
  const fnSource = extractSubmitShoppingListSource(source);

  const calls = [];
  const toastErrors = [];
  const toastSuccesses = [];

  const submitShoppingList = buildMockedSubmitFn(fnSource, {
    token: 'mock-valid-jwt-token',
    quoteDeadline: '',
    apiClient: {
      request: async (cfg) => {
        calls.push({ kind: 'request', method: cfg.method, url: cfg.url, data: cfg.data });
        return { data: { data: { request: { id: 41, version_number: 1, status: 'DRAFT' } } } };
      },
      post: async (url) => {
        calls.push({ kind: 'post', url });
        return { data: { data: { request: { id: 41 } } } };
      },
    },
    toast: {
      error: (m) => toastErrors.push(m),
      success: (m) => toastSuccesses.push(m),
    },
    setShoppingError: () => {},
    setShoppingBusy: () => {},
    setActiveRequest: () => {},
    setShoppingList: () => {},
    setDeliveryArea: () => {},
    setQuoteDeadline: () => {},
    setTargetPricePkr: () => {},
    setRequiredDeliveryDate: () => {},
    setBuyerTab: () => {},
    refreshRequests: async () => {},
  });

  await submitShoppingList(false);

  assert.equal(toastErrors.length, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'post');
  assert.equal(calls[0].url, '/procurement/requests');
  assert.equal(calls[0].data.quote_deadline, null);
  assert.equal(toastSuccesses.length, 1);
});

test('Authenticated publish path (mocked) serializes valid datetime-local to UTC ISO and calls /publish', async () => {
  const source = fs.readFileSync(rfqPagePath, 'utf8');
  const fnSource = extractSubmitShoppingListSource(source);

  const calls = [];
  const toastErrors = [];
  const toastSuccesses = [];
  const errorStates = [];
  let refreshed = false;
  let activeTab = null;

  const submitShoppingList = buildMockedSubmitFn(fnSource, {
    token: 'mock-valid-jwt-token',
    quoteDeadline: '2026-12-12T10:00',
    apiClient: {
      request: async (cfg) => {
        calls.push({ kind: 'request', method: cfg.method, url: cfg.url, data: cfg.data });
        return { data: { data: { request: { id: 42, version_number: 1, status: 'DRAFT' } } } };
      },
      post: async (url, body) => {
        calls.push({ kind: 'post', url, body });
        return { data: { data: { request: { id: 42, version_number: 2, status: 'OPEN' } } } };
      },
    },
    toast: {
      error: (m) => toastErrors.push(m),
      success: (m) => toastSuccesses.push(m),
    },
    setShoppingError: (m) => errorStates.push(m),
    setShoppingBusy: () => {},
    setActiveRequest: () => {},
    setShoppingList: () => {},
    setDeliveryArea: () => {},
    setQuoteDeadline: () => {},
    setTargetPricePkr: () => {},
    setRequiredDeliveryDate: () => {},
    setBuyerTab: (t) => { activeTab = t; },
    refreshRequests: async () => { refreshed = true; },
  });

  await submitShoppingList(true);

  assert.deepEqual(errorStates, ['']);
  assert.equal(toastErrors.length, 0);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, '/procurement/requests');
  assert.match(calls[0].data.quote_deadline, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.deepEqual(calls[1], { kind: 'post', url: '/procurement/requests/42/publish', body: { version_number: 1 } });
  assert.equal(refreshed, true);
  assert.equal(activeTab, 'requests');
  assert.equal(toastSuccesses.length, 1);
});

test('Malformed quoteDeadline surfaces clean validation error and makes zero API calls', async () => {
  const source = fs.readFileSync(rfqPagePath, 'utf8');
  const fnSource = extractSubmitShoppingListSource(source);

  const errorStates = [];
  const toastErrors = [];
  let apiCalls = 0;

  const submitShoppingList = buildMockedSubmitFn(fnSource, {
    token: 'mock-valid-jwt-token',
    quoteDeadline: 'not-a-valid-date',
    apiClient: {
      request: async () => { apiCalls++; return { data: { data: { request: { id: 1 } } } }; },
      post: async () => { apiCalls++; return { data: { data: { request: { id: 1 } } } }; },
    },
    toast: {
      error: (m) => toastErrors.push(m),
      success: () => {},
    },
    setShoppingError: (m) => errorStates.push(m),
    setShoppingBusy: () => {},
    setActiveRequest: () => {},
    setShoppingList: () => {},
    setDeliveryArea: () => {},
    setQuoteDeadline: () => {},
    setTargetPricePkr: () => {},
    setRequiredDeliveryDate: () => {},
    setBuyerTab: () => {},
    refreshRequests: async () => {},
  });

  await submitShoppingList(true);

  assert.equal(apiCalls, 0);
  assert.equal(toastErrors.length, 1);
  assert.equal(toastErrors[0], 'Please enter a valid quotation closing date and time.');
  assert.equal(errorStates[errorStates.length - 1], 'Please enter a valid quotation closing date and time.');
});
