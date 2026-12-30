import {
  extractDomainFromEmail,
  inferLocalProviderByEmail,
  isPersonalMicrosoftEmail,
} from '../src/utils/mailProviderInfer.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

// 1. 全球个人 Microsoft 后缀识别与企业/世纪互联边界
{
  const personalSamples = [
    'user@outlook.com',
    'user@outlook.jp',
    'user@outlook.de',
    'user@outlook.co.uk',
    'user@outlook.com.au',
    'user@hotmail.com',
    'user@hotmail.co.jp',
    'user@hotmail.fr',
    'user@live.com',
    'user@live.cn',
    'user@msn.com',
    'user@msn.cn',
  ];
  for (const em of personalSamples) {
    assert(
      isPersonalMicrosoftEmail(em) === true,
      `expected ${em} to be recognized as personal Microsoft account`
    );
    const inf = inferLocalProviderByEmail(em);
    assert(
      inf !== null &&
        inf.provider === 'outlook' &&
        inf.imapHost === 'outlook.office365.com' &&
        inf.authType === 'oauth2' &&
        inf.personalMicrosoft === true &&
        inf.matchedKnownDomain === true,
      `unexpected inference for ${em}: ${JSON.stringify(inf)}`
    );
  }

  assert(
    isPersonalMicrosoftEmail('admin@partner.outlook.cn') === false,
    '21Vianet partner.outlook.cn must not be treated as global personal MSA'
  );
  assert(
    isPersonalMicrosoftEmail('user@outlook.office365.com') === false,
    'outlook.office365.com infrastructure host must not match personal TLD rule'
  );

  const chinaM365 = inferLocalProviderByEmail('ops@corp.partner.onmschina.cn');
  assert(
    chinaM365?.provider === 'outlook' &&
      chinaM365.imapHost === 'partner.outlook.cn' &&
      chinaM365.proxyMode === 'direct' &&
      chinaM365.personalMicrosoft === false,
    `unexpected 21Vianet inference: ${JSON.stringify(chinaM365)}`
  );
}

// 2. 阿里云个人邮箱 vs 阿里企业邮、日本雅虎 vs 国际雅虎、Zoho 全区域、Proton Bridge
{
  const aliyunPersonal = inferLocalProviderByEmail('hello@aliyun.com');
  assert(
    aliyunPersonal?.imapHost === 'imap.aliyun.com' &&
      aliyunPersonal.proxyMode === 'direct' &&
      aliyunPersonal.matchedKnownDomain === true,
    `aliyun.com must map to imap.aliyun.com instead of qiye: ${JSON.stringify(aliyunPersonal)}`
  );

  const aliyunQiye = inferLocalProviderByEmail('admin@qiye.aliyun.com');
  assert(
    aliyunQiye?.provider === 'aliyun_qiye' &&
      aliyunQiye.imapHost === 'imap.qiye.aliyun.com',
    `qiye.aliyun.com should map to imap.qiye.aliyun.com`
  );

  const yahooJp = inferLocalProviderByEmail('taro@yahoo.co.jp');
  assert(
    yahooJp?.provider === 'yahoo' &&
      yahooJp.imapHost === 'imap.mail.yahoo.co.jp',
    `yahoo.co.jp must map to dedicated Japan server: ${JSON.stringify(yahooJp)}`
  );

  const yahooUk = inferLocalProviderByEmail('jane@yahoo.co.uk');
  assert(
    yahooUk?.provider === 'yahoo' &&
      yahooUk.imapHost === 'imap.mail.yahoo.com',
    `yahoo.co.uk should map to international Yahoo server`
  );

  const aol = inferLocalProviderByEmail('classic@aol.com');
  assert(
    aol?.imapHost === 'imap.aol.com' && aol.proxyMode === 'auto_proxy',
    `aol.com should map to imap.aol.com`
  );

  const zohoCn = inferLocalProviderByEmail('team@zoho.com.cn');
  assert(
    zohoCn?.provider === 'zoho' &&
      zohoCn.imapHost === 'imap.zoho.com.cn' &&
      zohoCn.proxyMode === 'direct',
    `zoho.com.cn should map to China Zoho direct endpoint`
  );

  const proton = inferLocalProviderByEmail('sec@proton.me');
  assert(
    proton?.imapHost === '127.0.0.1' &&
      proton.imapPort === 1143 &&
      proton.proxyMode === 'direct',
    `proton.me should point to local Proton Bridge 127.0.0.1:1143`
  );

  const linuxdo = inferLocalProviderByEmail('neo@linux.do');
  assert(
    linuxdo !== null &&
      linuxdo.provider === 'linuxdo' &&
      linuxdo.imapHost === 'mail.linux.do' &&
      linuxdo.imapPort === 993 &&
      linuxdo.proxyMode === 'auto_proxy' &&
      linuxdo.authType === 'password' &&
      linuxdo.matchedKnownDomain === true,
    `linux.do should map to mail.linux.do:993 auto_proxy: ${JSON.stringify(linuxdo)}`
  );
}

// 3. 未知自定义企业域名：绝不残留在 Gmail/QQ 旧主机，先回退 custom + imap.<domain> 等待 MX 修正
{
  assert(extractDomainFromEmail('  CTO@Acme-Cloud.IO. ') === 'acme-cloud.io', 'extractDomainFromEmail normalization');
  const unknownCorp = inferLocalProviderByEmail('cto@acme-cloud.io');
  assert(
    unknownCorp !== null &&
      unknownCorp.provider === 'custom' &&
      unknownCorp.imapHost === 'imap.acme-cloud.io' &&
      unknownCorp.matchedKnownDomain === false,
    `unknown domain must reset to custom imap.<domain>: ${JSON.stringify(unknownCorp)}`
  );
}

console.log('mailProviderInfer tests passed');
