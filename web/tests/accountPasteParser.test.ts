import assert from 'node:assert/strict';
import { parsePastedAccountTuple } from '../src/utils/accountPasteParser.ts';

// 1. 2 列：邮箱 ---- 密码 / 授权码（即使第 2 列较长也判定为密码模式）
{
  const parsed = parsePastedAccountTuple('alice@gmail.com----abcd efgh ijkl mnop');
  assert.ok(parsed);
  assert.equal(parsed.email, 'alice@gmail.com');
  assert.equal(parsed.authType, 'password');
  assert.equal(parsed.password, 'abcd efgh ijkl mnop');
  assert.equal(parsed.oauthClientId, undefined);
  assert.equal(parsed.oauthRefreshToken, undefined);

  const longSecret = 'A'.repeat(60);
  const longPwd = parsePastedAccountTuple(`alice@gmail.com----${longSecret}`);
  assert.ok(longPwd);
  assert.equal(longPwd.authType, 'password');
  assert.equal(longPwd.password, longSecret);
}

// 2. 各种分隔符：|、\t、,、双空格
{
  const pipe = parsePastedAccountTuple('bob@qq.com|qq16charauthcode|socks5://u:p@127.0.0.1:10808');
  assert.ok(pipe);
  assert.equal(pipe.email, 'bob@qq.com');
  assert.equal(pipe.authType, 'password');
  assert.equal(pipe.password, 'qq16charauthcode');
  assert.equal(pipe.proxyMode, 'custom');
  assert.equal(pipe.customProxy, 'socks5://u:p@127.0.0.1:10808');

  const tab = parsePastedAccountTuple('carol@163.com\tapp-code\tdirect');
  assert.ok(tab);
  assert.equal(tab.email, 'carol@163.com');
  assert.equal(tab.password, 'app-code');
  assert.equal(tab.proxyMode, 'direct');
  assert.equal(tab.customProxy, undefined);

  const comma = parsePastedAccountTuple('dave@icloud.com,app-pass,http://127.0.0.1:7890');
  assert.ok(comma);
  assert.equal(comma.email, 'dave@icloud.com');
  assert.equal(comma.password, 'app-pass');
  assert.equal(comma.proxyMode, 'custom');
  assert.equal(comma.customProxy, 'http://127.0.0.1:7890');

  const doubleSpace = parsePastedAccountTuple('erin@outlook.com  pass-code-123');
  assert.ok(doubleSpace);
  assert.equal(doubleSpace.authType, 'password');
  assert.equal(doubleSpace.password, 'pass-code-123');

  const hostProxy = parsePastedAccountTuple('frank@icloud.com----app-pass----1.2.3.5:8080:proxyuser:proxypass');
  assert.ok(hostProxy);
  assert.equal(hostProxy.proxyMode, 'custom');
  assert.equal(hostProxy.customProxy, '1.2.3.5:8080:proxyuser:proxypass');
}

// 3. Microsoft OAuth2 四元组：邮箱 + 密码 + RefreshToken + UUID ClientID（顺序可变）
{
  const uuid = '11111111-2222-3333-4444-555555555555';
  const parsed = parsePastedAccountTuple(`sub02@outlook.com----pass----M.C5xx_refresh_token----${uuid}`);
  assert.ok(parsed);
  assert.equal(parsed.email, 'sub02@outlook.com');
  assert.equal(parsed.authType, 'oauth2');
  assert.equal(parsed.password, 'pass');
  assert.equal(parsed.oauthRefreshToken, 'M.C5xx_refresh_token');
  assert.equal(parsed.oauthClientId, uuid);
  assert.equal(parsed.oauthProvider, 'outlook');

  const reordered = parsePastedAccountTuple(`work@hotmail.co.uk|${uuid}|0.A1a2b3c4d5e6f|app-pass`);
  assert.ok(reordered);
  assert.equal(reordered.authType, 'oauth2');
  assert.equal(reordered.oauthClientId, uuid);
  assert.equal(reordered.oauthRefreshToken, '0.A1a2b3c4d5e6f');
  assert.equal(reordered.password, 'app-pass');
}

// 4. 三元组 OAuth2（无密码）：邮箱 + ClientID + RefreshToken
{
  const uuid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const parsed = parsePastedAccountTuple(`sub03@outlook.com\t${uuid}\tM.R9zz_token`);
  assert.ok(parsed);
  assert.equal(parsed.authType, 'oauth2');
  assert.equal(parsed.oauthClientId, uuid);
  assert.equal(parsed.oauthRefreshToken, 'M.R9zz_token');
  assert.equal(parsed.password, undefined);
  assert.equal(parsed.oauthProvider, 'outlook');
}

// 5. Google OAuth2 五元组（含 GOCSPX Client Secret 与代理列）
{
  const gcid = '1234567890-abcdefghijklmnop.apps.googleusercontent.com';
  const parsed = parsePastedAccountTuple(
    `guser@gmail.com|1//0gLongGoogleRefreshToken|${gcid}|GOCSPX-abcDEF123|http://u:p@127.0.0.1:7890`
  );
  assert.ok(parsed);
  assert.equal(parsed.authType, 'oauth2');
  assert.equal(parsed.oauthProvider, 'google');
  assert.equal(parsed.oauthClientId, gcid);
  assert.equal(parsed.oauthRefreshToken, '1//0gLongGoogleRefreshToken');
  assert.equal(parsed.oauthClientSecret, 'GOCSPX-abcDEF123');
  assert.equal(parsed.proxyMode, 'custom');
  assert.equal(parsed.customProxy, 'http://u:p@127.0.0.1:7890');
}

// 6. 五元组 Microsoft OAuth2 + GOCSPX 密钥列
{
  const uuid = '99999999-8888-7777-6666-555555555555';
  const parsed = parsePastedAccountTuple(
    `m365@contoso.com----pass----GOCSPX-microsoft-secret----${uuid}----0.A9tokenValue`
  );
  assert.ok(parsed);
  assert.equal(parsed.authType, 'oauth2');
  assert.equal(parsed.oauthClientId, uuid);
  assert.equal(parsed.oauthRefreshToken, '0.A9tokenValue');
  assert.equal(parsed.oauthClientSecret, 'GOCSPX-microsoft-secret');
  assert.equal(parsed.password, 'pass');
}

// 7. 非法 / 不完整输入返回 null
{
  assert.equal(parsePastedAccountTuple(''), null);
  assert.equal(parsePastedAccountTuple('alice@gmail.com'), null);
  assert.equal(parsePastedAccountTuple('not-an-email----password'), null);
  assert.equal(parsePastedAccountTuple('a@b.com----pass----token----cid----x----extra'), null);
  assert.equal(parsePastedAccountTuple('a@b.com----pass\nc@d.com----pass2'), null);
  assert.equal(parsePastedAccountTuple('alice@gmail.com----11111111-2222-3333-4444-555555555555'), null);
}
// 9. Google 3 元组省略 Client ID 时仍应依据 GOCSPX-/1// 特征判定为 google 而非 outlook
{
  const googleTuple = parsePastedAccountTuple(
    'guser@gmail.com----1//0gRefreshTokenValueLongEnoughForPrefix----GOCSPX-abc123DEF456'
  );
  assert.ok(googleTuple);
  assert.equal(googleTuple.authType, 'oauth2');
  assert.equal(googleTuple.oauthProvider, 'google');
  assert.equal(googleTuple.oauthRefreshToken, '1//0gRefreshTokenValueLongEnoughForPrefix');
  assert.equal(googleTuple.oauthClientSecret, 'GOCSPX-abc123DEF456');
  assert.equal(googleTuple.oauthClientId, undefined);
}
