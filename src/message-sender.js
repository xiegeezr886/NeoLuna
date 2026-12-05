import { safeNumber } from './util.js';

// Keep only attributes reported on this message. Missing role is not proof
// of membership or administrator privileges; never infer it from the card.
export function senderAttributes(scene, info) {
  const attrs = {};
  if (!info) return attrs;
  if (['male', 'female', 'unknown'].includes(info.sex)) attrs.sex = info.sex;
  if (Number.isSafeInteger(info.age) && info.age >= 0) attrs.age = info.age;
  if (scene === 'group') {
    for (const key of ['card', 'area', 'title']) if (typeof info[key] === 'string') attrs[key] = info[key];
    if (typeof info.level === 'string' || Number.isSafeInteger(info.level)) attrs.level = String(info.level);
    if (['member', 'admin', 'owner'].includes(info.role)) attrs.role = info.role;
  }
  return attrs;
}

export function messageSender(ref) {
  return { sex: 'unknown', age: 0, ...ref.senderAttributes,
    user_id: safeNumber(ref.sender, 'user_id'), nickname: ref.nickname ?? '' };
}
