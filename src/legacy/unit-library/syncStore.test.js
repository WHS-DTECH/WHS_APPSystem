'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { validateSource } = require('./syncStore');
const { toAssessments } = require('./app');

test('Junior source accepts only distinct named units', () => {
  assert.deepEqual(validateSource('junior-units', ['Digital skills', 'Design project']), [
    'Digital skills',
    'Design project'
  ]);
  assert.throws(() => validateSource('junior-units', ['Digital skills', ' digital SKILLS ']), /duplicate/);
  assert.throws(() => validateSource('junior-units', ['Replace with a unit']), /real name/);
});

test('Senior source requires distinct numbered standards and preserves standard names', () => {
  const standards = validateSource('senior-standards', [{ number: '91906', title: 'Programming' }]);
  assert.deepEqual(standards, [{ number: '91906', title: 'Programming' }]);
  assert.deepEqual(toAssessments('senior-standards', standards), ['91906 - Programming']);
  assert.throws(() => validateSource('senior-standards', [{ number: 'bad', title: 'Programming' }]), /valid standard number/);
  assert.throws(() => validateSource('senior-standards', [
    { number: '91906', title: 'Programming' }, { number: '91906', title: 'Another title' }
  ]), /duplicate/);
});
