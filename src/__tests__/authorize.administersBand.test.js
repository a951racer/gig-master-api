const { administersBand } = require('../middleware/authorize');

const claims = (c) => ({ tokenClaims: c });

describe('administersBand', () => {
  test('system administrator administers any band', () => {
    expect(administersBand(claims({ role: 'system_administrator' }), 'b1')).toBe(true);
  });

  test('band admin of the given band', () => {
    const req = claims({ bands: [{ id: 'b1', name: 'A', isAdmin: true }] });
    expect(administersBand(req, 'b1')).toBe(true);
  });

  test('plain member is not an administrator', () => {
    const req = claims({ bands: [{ id: 'b1', name: 'A', isAdmin: false }] });
    expect(administersBand(req, 'b1')).toBe(false);
  });

  test('admin of a different band only', () => {
    const req = claims({ bands: [{ id: 'b2', name: 'B', isAdmin: true }] });
    expect(administersBand(req, 'b1')).toBe(false);
  });

  test('missing or empty claims', () => {
    expect(administersBand({}, 'b1')).toBe(false);
    expect(administersBand(claims({}), 'b1')).toBe(false);
    expect(administersBand(claims({ bands: [] }), 'b1')).toBe(false);
  });

  test('accepts an ObjectId-like bandId via String()', () => {
    const id = { toString: () => 'abc123' };
    const req = claims({ bands: [{ id: 'abc123', name: 'A', isAdmin: true }] });
    expect(administersBand(req, id)).toBe(true);
  });
});
