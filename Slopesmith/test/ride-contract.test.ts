// tier: fast

import assert from 'node:assert/strict';
import {
  RIDE_AIR_LEVEL_RATE,
  RIDE_CONTACT_SEPARATION_SPEED,
  RIDE_CONTRACT_PROFILE,
  RIDE_CONTRACT_SCHEMA,
  RIDE_CONTRACT_VERSION,
  RIDE_GOLD_SNOWDREAM_TAKEOFFS,
  RIDE_GROUND_ORIENT_GAIN,
  RIDE_GROUND_QUADRATIC_DRAG,
  RIDE_GROUND_TANGENTIAL_PULL,
  RIDE_SIMULATION_HZ,
  RIDE_SURFACE_ROWS,
} from '../src/app/ride/ride-contract.generated';
import {
  AIR_LEVEL_RATE,
  CONTACT_SEPARATION_SPEED,
  GROUND_TANGENTIAL_PULL,
  GROUND_ORIENT_GAIN,
  SURFACE_ROWS,
} from '../src/app/ride/physics';

assert.equal(RIDE_CONTRACT_SCHEMA, 'ride-contract/v1');
assert.equal(RIDE_CONTRACT_VERSION, 1);
assert.equal(RIDE_CONTRACT_PROFILE, 'pal-carving-response-2026-09-15');
assert.equal(RIDE_SIMULATION_HZ, 60);
assert.equal(RIDE_GROUND_QUADRATIC_DRAG, 0);
assert.equal(RIDE_SURFACE_ROWS.length, 20);
assert.deepEqual(
  RIDE_SURFACE_ROWS.map(row => row.type),
  Array.from({ length: 20 }, (_, i) => i),
);
assert.equal(RIDE_GOLD_SNOWDREAM_TAKEOFFS.length, 3);

// Slopesmith's public physics surface is now aliases over the generated contract, not a second table/constant set.
assert.strictEqual(SURFACE_ROWS, RIDE_SURFACE_ROWS);
assert.equal(GROUND_TANGENTIAL_PULL, RIDE_GROUND_TANGENTIAL_PULL);
assert.equal(GROUND_ORIENT_GAIN, RIDE_GROUND_ORIENT_GAIN);
assert.equal(AIR_LEVEL_RATE, RIDE_AIR_LEVEL_RATE);
assert.equal(CONTACT_SEPARATION_SPEED, RIDE_CONTACT_SEPARATION_SPEED);

console.log('RIDE CONTRACT: PASS');
