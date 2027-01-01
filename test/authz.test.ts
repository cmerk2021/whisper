import { describe, expect, it } from 'vitest';
import { isAuthorized } from '../src/util/authz.js';

describe('authorization check', () => {
  const allowed = ['111111111111111111', '222222222222222222'];

  it('allows Administrators regardless of roles', () => {
    expect(isAuthorized({ isAdministrator: true, roleIds: [] }, [])).toBe(true);
    expect(isAuthorized({ isAdministrator: true, roleIds: [] }, allowed)).toBe(true);
  });

  it('allows members holding an allowed role', () => {
    expect(isAuthorized({ isAdministrator: false, roleIds: ['999', '222222222222222222'] }, allowed)).toBe(true);
  });

  it('denies members with neither', () => {
    expect(isAuthorized({ isAdministrator: false, roleIds: ['999'] }, allowed)).toBe(false);
    expect(isAuthorized({ isAdministrator: false, roleIds: [] }, allowed)).toBe(false);
    expect(isAuthorized({ isAdministrator: false, roleIds: ['111111111111111111'] }, [])).toBe(false);
  });
});
