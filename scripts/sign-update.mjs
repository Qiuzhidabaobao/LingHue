import { generateKeyPairSync, createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

const publicKeyFile = fileURLToPath(new URL('../src/main/services/updatePublicKey.ts', import.meta.url));
const privateKeyFile = path.join(homedir(), 'linghue-release-private.pem');
const [command, installer, version] = process.argv.slice(2);

function publicKeySource(key) {
  return '// LingHue release verification key.\nexport const UPDATE_PUBLIC_KEY = ' +
    JSON.stringify(key.export({ type: 'spki', format: 'pem' })) + ';\n';
}

if (command === 'keygen' && !installer) {
  const source = await fs.readFile(publicKeyFile, 'utf8');
  if (!source.includes("UPDATE_PUBLIC_KEY = '';")) throw new Error('已配置公钥，拒绝覆盖');
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  await fs.writeFile(privateKeyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), {
    flag: 'wx',
    mode: 0o600,
  });
  await fs.writeFile(publicKeyFile, publicKeySource(publicKey));
  console.log('公钥已写入源码。请妥善保管并备份私钥：' + privateKeyFile);
} else if (command === 'sign' && installer && version) {
  const name = path.basename(installer);
  if (!/^LingHue-[a-z0-9._-]+\.exe$/i.test(name) ||
      !/^\d+\.\d+\.\d+(?:\.\d+)?(?:-[a-z0-9.-]+)?$/i.test(version)) {
    throw new Error('安装包文件名或版本格式无效');
  }
  const privateKey = createPrivateKey(await fs.readFile(privateKeyFile));
  if ((await fs.readFile(publicKeyFile, 'utf8')).replace(/\r\n/g, '\n') !== publicKeySource(createPublicKey(privateKey))) {
    throw new Error('私钥与程序内置公钥不匹配');
  }
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(installer)) hash.update(chunk);
  const payload = JSON.stringify({
    product: 'Qiuzhidabaobao/LingHue',
    name,
    version,
    sha256: hash.digest('hex'),
  });
  const signature = sign(null, Buffer.from(payload), privateKey).toString('base64');
  const output = path.join(path.dirname(installer), 'LingHue-update.json');
  await fs.writeFile(output, JSON.stringify({ payload, signature }) + '\n');
  console.log(output);
} else {
  throw new Error('用法：node scripts/sign-update.mjs keygen 或 node scripts/sign-update.mjs sign <安装包> <版本>');
}
