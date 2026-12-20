import { test } from 'node:test'
import assert from 'node:assert/strict'

// Temporary negative control: the first PR check must fail without a deployment.
test('release gate rejects a deliberately failing revision', () => {
  assert.fail('Controlled failure for release-gate verification')
})
