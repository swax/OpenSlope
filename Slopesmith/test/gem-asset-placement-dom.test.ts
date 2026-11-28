// tier: fast
// environment: dom
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { installTestDom } from './dom-test-support';
import { loadDomFixture } from './dom-fixture-support';
import { specialPropNode } from '../src/core/props/special';
const cleanup = installTestDom();
let dispose: (() => Promise<void>) | undefined;
try {
  document.body.innerHTML = '<div id="toast"></div>';
  dispose = await loadDomFixture(new URL('./gem-asset-placement.fixture.ts', import.meta.url));
  const placement = (window as any).gemPlacement;
  const setScore = (value: number) => {
    const input = [...document.querySelectorAll<HTMLInputElement>('input')].find(
      field => field.closest('.lil-controller')?.querySelector('.lil-name')?.textContent === 'score multiplier',
    );
    assert(input, 'score multiplier input');
    input.focus();
    input.value = String(value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.blur();
  };
  const button = (name: string) => {
    const found = [...document.querySelectorAll('button')].find(button => button.textContent === name);
    assert(found, name);
    return found;
  };
  const drop = async (count: number) => {
    button('Add gem').click();
    if (count === 1) assert(button('Prop settings').disabled);
    button('Drop gem').click();
    const deadline = Date.now() + 3000;
    while (placement.state().document.props?.length !== count) {
      assert(Date.now() < deadline, 'gem placement completes');
      await setImmediate();
    }
  };
  await drop(1);
  assert(!button('Prop settings').disabled);
  button('Prop settings').click();
  let state = placement.state();
  assert.equal(state.advanced, `prop:${state.document.props[0].id}`);
  assert.match(state.document.props[0].level, /^asset2:.*:prop:203:/);
  await drop(2);
  button('Effects').click();
  assert.equal(placement.state().opened, 'effects');
  button('Add gem').click();
  const models = [...document.querySelectorAll('select option')].map(option => option.textContent);
  assert(models.includes('Tricky · Yellow') && models.includes('SSX 3 · Black'));
  setScore(7);
  button('Choose from Prop Library…').click();
  placement.chooseCrate();
  button('Drop gem').click();
  const deadline = Date.now() + 3000;
  while (placement.state().document.props.length !== 3) {
    assert(Date.now() < deadline);
    await setImmediate();
  }
  const crate = placement.state().document.props[2];
  assert.equal(crate.level, '@import');
  assert.equal(crate.name, 'Crate');
  assert.equal(specialPropNode(placement.state().document.effects, crate, 'gem')?.payload.MultiplierScore, 7);
  placement.selectGem(0);
  const original = placement.state().document.props[0];
  const effects = JSON.stringify(placement.state().document.effects);
  button('Choose from Prop Library…').click();
  placement.chooseCrate();
  while (original.level !== '@import') {
    assert(Date.now() < deadline);
    await setImmediate();
  }
  assert.equal(original.model, crate.model);
  assert.equal(
    JSON.stringify(placement.state().document.effects),
    effects,
    'swapping artwork retains the score and pickup graph',
  );
  setScore(4);
  assert.equal(original.level, '@import');
  assert.equal(specialPropNode(placement.state().document.effects, original, 'gem')?.payload.MultiplierScore, 4);
  placement.selectLegacyGem();
  setScore(6);
  while (placement.state().document.gems.length) {
    assert(Date.now() < deadline);
    await setImmediate();
  }
  const promoted = placement.state().document.props.at(-1);
  assert.equal(promoted.model, 203);
  assert.equal(specialPropNode(placement.state().document.effects, promoted, 'gem')?.payload.MultiplierScore, 6);
  await placement.armRail('ALASKA/rail.png');
  state = placement.state();
  assert.match(state.document.rails.at(-1).texture, /^asset2:.*:texture:rail.png:/);
  await placement.armRail('Custom/my-rail.png');
  state = placement.state();
  assert.equal(state.document.rails.at(-1).texture, 'Custom/my-rail.png');
  const before = JSON.stringify(state.document);
  await placement.armRail('ALASKA/missing.png');
  assert.equal(JSON.stringify(placement.state().document), before);
  console.log('PASS gem/rail asset identities, settings/effects navigation, custom textures and missing-art isolation');
} finally {
  await dispose?.();
  await cleanup();
}
