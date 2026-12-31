import assert from 'node:assert/strict';
import {
  extractRadarRecipientAddresses,
  isNewRadarMessage,
  matchOTPRadarMessage,
} from '../src/utils/otpRadarMatch.ts';

// 1. 收件地址解析：大小写不敏感、去重、忽略显示名/尖括号
assert.deepEqual(
  extractRadarRecipientAddresses('Alice <Alice@Example.com>, "Bob" <bob@x.com>, alice@example.com'),
  ['alice@example.com', 'bob@x.com']
);
assert.deepEqual(extractRadarRecipientAddresses(''), []);
assert.deepEqual(extractRadarRecipientAddresses('not-an-email'), []);

const aliasState = {
  accountId: 7,
  targetAddress: 'alice+cursor@example.com',
  accountEmail: 'alice@example.com',
};

// 2. 等待具体子地址：同账号其它子地址/旧码不得命中
assert.equal(
  matchOTPRadarMessage(aliasState, {
    id: 101,
    account_id: 7,
    to_address: 'alice+github@example.com',
  }),
  false
);
// 无边界子串包含不得命中
assert.equal(
  matchOTPRadarMessage(aliasState, {
    id: 102,
    account_id: 99,
    to_address: 'xalice+cursor@example.com',
  }),
  false
);
// 目标独立收件项精确命中（即使与主号同列）才捕获
assert.equal(
  matchOTPRadarMessage(aliasState, {
    id: 103,
    account_id: 7,
    to_address: 'alice+cursor@example.com, master@gmail.com',
  }),
  true
);
// 跨账号转发到该子地址同样命中
assert.equal(
  matchOTPRadarMessage(aliasState, {
    id: 104,
    account_id: 8,
    to_address: 'ALICE+CURSOR@example.com',
  }),
  true
);

// 3. 等待主邮箱：同账号任意新码命中；其它账号仅精确收件项命中
const mainState = {
  accountId: 7,
  targetAddress: 'alice@example.com',
  accountEmail: 'alice@example.com',
};
assert.equal(
  matchOTPRadarMessage(mainState, {
    id: 201,
    account_id: 7,
    to_address: 'alice+github@example.com',
  }),
  true
);
assert.equal(
  matchOTPRadarMessage(mainState, {
    id: 202,
    account_id: 8,
    to_address: 'alice@example.com',
  }),
  true
);
assert.equal(
  matchOTPRadarMessage(mainState, {
    id: 203,
    account_id: 8,
    to_address: 'bob@example.com',
  }),
  false
);

// 4. 消息水位：仅接受启动后新持久化的消息 ID
assert.equal(isNewRadarMessage(0, 1), true);
assert.equal(isNewRadarMessage(undefined, 5), true);
assert.equal(isNewRadarMessage(100, 100), false);
assert.equal(isNewRadarMessage(100, 99), false);
assert.equal(isNewRadarMessage(100, 101), true);
assert.equal(isNewRadarMessage(100, 0), false);
assert.equal(isNewRadarMessage(100, Number.NaN), false);

console.log('otpRadarMatch.test.ts: all assertions passed');
