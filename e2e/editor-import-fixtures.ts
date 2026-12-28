export const stepType = 'com.mirth.connect.plugins.javascriptstep.JavaScriptStep';
export const ruleType = 'com.mirth.connect.plugins.javascriptrule.JavaScriptRule';
export const templateText = (value: any) => value?.['@encoding'] === 'base64' ? Buffer.from(value.$, 'base64').toString('utf8') : value;
export const step = (name: string) => ({ '@version': '4.6.0', name, sequenceNumber: '0', enabled: true, script: 'return true;' });
export const xml = (key: string, value: any): string => {
    if (Array.isArray(value)) return value.map(child => xml(key, child)).join('');
    const escape = (text: any) => String(text ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
    if (!value || typeof value !== 'object') return `<${key}>${escape(value)}</${key}>`;
    const entries = Object.entries(value);
    return `<${key}${entries.filter(([name]) => name.startsWith('@')).map(([name, child]) => ` ${name.slice(1)}="${escape(child)}"`).join('')}>${entries.filter(([name]) => !name.startsWith('@')).map(([name, child]) => name === '$' ? escape(child) : xml(name, child)).join('')}</${key}>`;
};
