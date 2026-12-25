// @ts-check
/**
 * Contrat de la semaine type : la grille de la page Objectifs (goals.html, semaine.js)
 * et son fond dans le calendrier (calendar-planner.html, semaine-fond.js).
 * Conception : docs/objectifs.md. API : test_semaine.py. Tout est simulé (page.route).
 *
 *   grille      : #semaine-grille, .semaine-colonne[data-jour="mon".."sun"], de 6 h à minuit
 *                 (plus tôt si un créneau l'exige) ; .semaine-creneau[data-source][data-jour]
 *                 [data-debut][data-fin] par créneau, blocs et objectifs
 *   sources     : #semaine-blocs / #semaine-objectifs, .semaine-source[data-uuid] ; son bouton
 *                 .semaine-choisir l'arme (aria-pressed) : dessiner sur la grille lui ajoute alors
 *                 un créneau. On peut aussi la glisser sur la grille (1 h).
 *   sans arme   : tirer sur un espace libre ouvre #semaine-bulle, « C'est pour quoi ? »
 *   créneau     : glisser = déplacer, tirer .semaine-poignee = changer la fin, cliquer = bulle
 *                 (#creneau-debut, #creneau-fin, .semaine-jour[data-jour], supprimer)
 *   écriture    : immédiate. #semaine-message annonce, avec « Annuler ». Un refus remet
 *                 l'état enregistré et s'affiche dans #semaine-erreur.
 *   réalisme    : .semaine-besoin par objectif, #semaine-verdict pour l'ensemble
 */
const { test, expect } = require('@playwright/test');

test.use({ timezoneId: 'Europe/Paris', locale: 'fr-FR', viewport: { width: 1300, height: 1100 } });
test.describe.configure({ mode: 'parallel' });

const GREC = '11111111-1111-4111-8111-111111111111';
const ORIENTATION = '22222222-2222-4222-8222-222222222222';
const SITE = '33333333-3333-4333-8333-333333333333';
const TRAVAIL = '77777777-7777-4777-8777-777777777777';
const PERSO = '88888888-8888-4888-8888-888888888888';

const c = (jour, debut, fin) => ({ jour, debut, fin });
const OUVRES = ['mon', 'tue', 'wed', 'thu', 'fri'];
// Lundi 4 janvier 2027, 10 h à Paris ; les objectifs finissent dix semaines plus tard.
const MAINTENANT = new Date('2027-01-04T09:00:00Z');
const FIN = '20270315T090000Z';

const objectif = (champs) => ({
  uuid: GREC, phrase: 'Grec', projet: 'Perso.Grec', tags: ['perso'], nature: 'time',
  cible: 1200, tolerance: 25, debut: '20270101T000000Z', fin: FIN, creneaux: [],
  statut: { statut: 'a_l_heure', realise: 0 }, taches: null, charge: null, prochaine: null, ...champs,
});
const travail = () => ({ uuid: TRAVAIL, nom: 'Travail', genre: 'pro',
  creneaux: OUVRES.map((j) => c(j, '08:00', '12:00')) });
const perso = () => ({ uuid: PERSO, nom: 'Temps perso', genre: 'perso',
  creneaux: [c('sat', '09:00', '12:00')] });

async function ouvrir(page, { goals = [objectif({})], blocs = [travail(), perso()], modele = [], refus = null } = {}) {
  const etat = { ecrits: [], goals: 0 };
  await page.clock.setFixedTime(MAINTENANT);
  await page.route('**/api/goals', (r) => { etat.goals++; return r.fulfill({ json: { goals, illisibles: [] } }); });
  await page.route('**/api/semaine', (r) =>
    r.fulfill({ json: { blocs, objectifs: goals, illisibles: [], modele } }));
  const ecrire = (genre) => (r) => {
    const methode = r.request().method();
    const uuid = r.request().url().split('/').pop();
    const corps = r.request().postDataJSON();
    etat.ecrits.push({ genre, methode, uuid: methode === 'POST' ? null : uuid, corps });
    if (refus) return r.fulfill(refus);
    const cree = `99999999-9999-4999-8999-${String(etat.ecrits.length).padStart(12, '0')}`;
    const rendu = { ...corps, uuid: methode === 'POST' ? cree : uuid };
    return r.fulfill({ json: { success: true, [genre]: rendu } });
  };
  await page.route('**/api/goals/*', ecrire('goal'));
  await page.route('**/api/blocs', ecrire('bloc'));
  await page.route('**/api/blocs/*', ecrire('bloc'));
  await page.route('**/api/projects', (r) => r.fulfill({ json: { success: true, projects: [] } }));
  await page.route('**/api/contexts', (r) => r.fulfill({ json: [] }));
  await page.goto('/goals.html');
  await expect(page.locator('#semaine-objectifs .semaine-source')).toHaveCount(goals.length);
  await expect(page.locator('#semaine-blocs .semaine-source')).toHaveCount(blocs.length);
  return etat;
}

const creneaux = (page, uuid) => page.locator(`.semaine-creneau[data-source="${uuid}"]`);
const besoin = (page, uuid) => page.locator(`.semaine-source[data-uuid="${uuid}"] .semaine-besoin`);

/** Point de la grille : la grille commence à 6 h et finit à minuit. */
async function point(page, jour, heure) {
  const b = await page.locator(`.semaine-colonne[data-jour="${jour}"]`).boundingBox();
  if (!b) throw new Error('colonne introuvable');
  return { x: b.x + b.width / 2, y: b.y + ((heure - 6) / 18) * b.height };
}
async function tirer(page, a, b) {
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
}
const dessiner = async (page, jour, de, a) =>
  tirer(page, await point(page, jour, de), await point(page, jour, a));

test.describe('Semaine type : la grille', () => {
  test('blocs et objectifs visibles, posés à leur heure', async ({ page }) => {
    const etat = await ouvrir(page, { goals: [objectif({ creneaux: [c('sat', '10:00', '11:00')] })] });
    await expect(creneaux(page, TRAVAIL)).toHaveCount(5);
    await expect(creneaux(page, GREC)).toContainText('Grec');
    const haut = (await point(page, 'sat', 10)).y;
    const boite = await creneaux(page, GREC).boundingBox();
    expect(Math.abs((boite?.y ?? 0) - haut)).toBeLessThan(3);
    expect(etat.goals).toBe(1);
  });

  test('objectif armé : dessiner ajoute un créneau, même par-dessus un bloc', async ({ page }) => {
    const etat = await ouvrir(page);
    const bouton = page.locator(`.semaine-source[data-uuid="${GREC}"] .semaine-choisir`);
    await bouton.click();
    await expect(bouton).toHaveAttribute('aria-pressed', 'true');
    await dessiner(page, 'sat', 9, 10.5);
    await expect(creneaux(page, GREC)).toHaveCount(1);
    await expect.poll(() => etat.ecrits.length).toBe(1);
    expect(etat.ecrits[0]).toEqual({ genre: 'goal', methode: 'PUT', uuid: GREC, corps: {
      phrase: 'Grec', nature: 'time', cible: 1200, tolerance: 25, debut: '20270101T000000Z',
      fin: FIN, projet: 'Perso.Grec', tags: ['perso'], creneaux: [c('sat', '09:00', '10:30')] } });
    // Le bloc en dessous n'a pas bougé, et l'objectif reste armé pour le créneau suivant.
    await dessiner(page, 'sun', 9, 10);
    await expect.poll(() => etat.ecrits.length).toBe(2);
    expect(etat.ecrits[1].corps.creneaux).toHaveLength(2);
    await expect(creneaux(page, PERSO)).toHaveCount(1);
  });

  test('le formulaire ouvert suit la grille, et ne l’efface pas en s’enregistrant', async ({ page }) => {
    const etat = await ouvrir(page);
    await page.click(`#objectifs-liste li[data-uuid="${GREC}"] .objectif-modifier`);
    await page.click(`.semaine-source[data-uuid="${GREC}"] .semaine-choisir`);
    await dessiner(page, 'sun', 9, 10);
    await expect(page.locator('#objectif-creneaux .objectif-creneau')).toHaveCount(1);
    await expect.poll(() => etat.ecrits.length).toBe(1);
    await page.click('#objectif-enregistrer');
    await expect.poll(() => etat.ecrits.length).toBe(2);
    expect(etat.ecrits[1].corps.creneaux).toEqual([c('sun', '09:00', '10:00')]);
  });

  test('sans arme, dessiner demande pour quoi : nouveau bloc perso', async ({ page }) => {
    const etat = await ouvrir(page);
    await dessiner(page, 'mon', 18, 20);
    const bulle = page.locator('#semaine-bulle');
    await expect(bulle).toContainText('pour quoi');
    await bulle.locator('#nouveau-bloc-nom').fill('Famille');
    await bulle.getByRole('button', { name: 'Perso', exact: true }).click();
    await expect(page.locator('#semaine-blocs')).toContainText('Famille');
    await expect.poll(() => etat.ecrits.length).toBe(1);
    expect(etat.ecrits[0]).toEqual({ genre: 'bloc', methode: 'POST', uuid: null,
      corps: { nom: 'Famille', genre: 'perso', creneaux: [c('mon', '18:00', '20:00')] } });
    await expect(bulle).toBeHidden();
  });

  test('sans arme, la bulle propose aussi un objectif existant ; Échap annule', async ({ page }) => {
    const etat = await ouvrir(page);
    await dessiner(page, 'mon', 18, 20);
    await page.keyboard.press('Escape');
    await expect(page.locator('#semaine-bulle')).toBeHidden();
    await dessiner(page, 'tue', 18, 19);
    await page.locator('#semaine-bulle').getByRole('button', { name: 'Grec' }).click();
    await expect.poll(() => etat.ecrits.length).toBe(1);
    expect(etat.ecrits[0].corps.creneaux).toEqual([c('tue', '18:00', '19:00')]);
  });

  test('glisser un objectif du panneau sur la grille : une heure', async ({ page }) => {
    const etat = await ouvrir(page);
    const b = await page.locator(`.semaine-source[data-uuid="${GREC}"] .semaine-choisir`).boundingBox();
    if (!b) throw new Error('source introuvable');
    await tirer(page, { x: b.x + 20, y: b.y + 10 }, await point(page, 'thu', 18));
    await expect.poll(() => etat.ecrits.length).toBe(1);
    expect(etat.ecrits[0].corps.creneaux).toEqual([c('thu', '18:00', '19:00')]);
  });

  test('déplacer un autre jour, puis étirer jusqu’à minuit', async ({ page }) => {
    const etat = await ouvrir(page);
    await tirer(page, await point(page, 'sat', 10), await point(page, 'sun', 20));
    await expect.poll(() => etat.ecrits.length).toBe(1);
    expect(etat.ecrits[0].corps.creneaux).toEqual([c('sun', '19:00', '22:00')]);
    const p = await creneaux(page, PERSO).locator('.semaine-poignee').boundingBox();
    if (!p) throw new Error('poignée introuvable');
    await tirer(page, { x: p.x + p.width / 2, y: p.y + p.height / 2 }, await point(page, 'sun', 24.2));
    await expect.poll(() => etat.ecrits.length).toBe(2);
    expect(etat.ecrits[1].corps.creneaux).toEqual([c('sun', '19:00', '23:59')]);
    await expect(page.locator(`.semaine-source[data-uuid="${PERSO}"]`)).toContainText('5 h');
  });

  test('cliquer un créneau : copier sur un jour, changer l’horaire, supprimer, annuler', async ({ page }) => {
    const etat = await ouvrir(page);
    await creneaux(page, PERSO).click();
    await page.click('#semaine-bulle .semaine-jour[data-jour="sun"]');
    await expect(creneaux(page, PERSO)).toHaveCount(2);
    await page.fill('#creneau-fin', '13:00');
    await page.locator('#creneau-fin').blur();
    await expect.poll(() => etat.ecrits.at(-1)?.corps.creneaux).toEqual(
      [c('sat', '09:00', '13:00'), c('sun', '09:00', '13:00')]);
    await page.locator('#semaine-bulle').getByRole('button', { name: /Supprimer/ }).click();
    await expect(creneaux(page, PERSO)).toHaveCount(0);
    await page.locator('#semaine-message').getByRole('button', { name: 'Annuler' }).click();
    await expect(creneaux(page, PERSO)).toHaveCount(2);
    await expect.poll(() => etat.ecrits.at(-1)?.corps.creneaux.length).toBe(2);
  });

  test('deux créneaux de la même source qui se touchent n’en font qu’un', async ({ page }) => {
    const etat = await ouvrir(page);
    await page.click(`.semaine-source[data-uuid="${PERSO}"] .semaine-choisir`);
    await dessiner(page, 'sat', 11, 14);
    await expect.poll(() => etat.ecrits.length).toBe(1);
    expect(etat.ecrits[0].corps.creneaux).toEqual([c('sat', '09:00', '14:00')]);
  });

  test('refus du serveur : la grille revient à l’état enregistré, l’erreur se voit', async ({ page }) => {
    const etat = await ouvrir(page, { refus: { status: 400, json: { detail: { erreurs: ['Date de fin absente.'] } } } });
    await page.click(`.semaine-source[data-uuid="${GREC}"] .semaine-choisir`);
    await dessiner(page, 'sun', 9, 10);
    await expect(page.locator('#semaine-erreur')).toContainText('Date de fin absente.');
    await expect(creneaux(page, GREC)).toHaveCount(0);
    expect(etat.ecrits).toHaveLength(1);
  });

  test('renommer puis supprimer un bloc', async ({ page }) => {
    const etat = await ouvrir(page);
    await page.click(`.semaine-source[data-uuid="${PERSO}"] .semaine-reglages`);
    await page.fill('#bloc-nom', 'Sport');
    await page.locator('#bloc-nom').press('Enter');
    await expect.poll(() => etat.ecrits.length).toBe(1);
    expect(etat.ecrits[0].corps.nom).toBe('Sport');
    await page.click(`.semaine-source[data-uuid="${PERSO}"] .semaine-reglages`);
    await page.locator('#semaine-bulle').getByRole('button', { name: /Supprimer/ }).click();
    await expect.poll(() => etat.ecrits.length).toBe(2);
    expect(etat.ecrits[1]).toMatchObject({ methode: 'DELETE', uuid: PERSO });
    await expect(page.locator('#semaine-blocs .semaine-source')).toHaveCount(1);
  });

  test('ajouter un bloc ne recolore pas les autres', async ({ page }) => {
    const asso = { uuid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', nom: 'Asso', genre: 'perso', creneaux: [c('fri', '19:00', '20:00')] };
    const etat = await ouvrir(page, { blocs: [travail(), asso, perso()] });
    const couleur = (uuid) => creneaux(page, uuid).first().evaluate((e) => e.style.background);
    const avant = [await couleur(asso.uuid), await couleur(PERSO)];
    await dessiner(page, 'sun', 14, 16);
    await page.fill('#nouveau-bloc-nom', 'Famille');
    await page.locator('#semaine-bulle').getByRole('button', { name: 'Perso', exact: true }).click();
    await expect.poll(() => etat.ecrits.length).toBe(1);
    await expect(page.locator('#semaine-blocs .semaine-source[data-uuid^="99999999"]')).toHaveCount(1);
    expect([await couleur(asso.uuid), await couleur(PERSO)]).toEqual(avant);
  });

  test('semaine vide : partir de ses horaires habituels', async ({ page }) => {
    const modele = [{ nom: 'Travail', genre: 'pro', creneaux: [c('mon', '08:30', '12:00')] },
                    { nom: 'Asso', genre: 'perso', creneaux: [c('fri', '19:30', '20:30')] }];
    const etat = await ouvrir(page, { blocs: [], modele });
    await expect(page.locator('#semaine-vide')).toContainText('Travail');
    await page.locator('#semaine-vide').getByRole('button').first().click();
    await expect(page.locator('#semaine-blocs .semaine-source')).toHaveCount(2);
    await expect(page.locator('#semaine-vide')).toBeHidden();
    await expect.poll(() => etat.ecrits.map((e) => e.corps)).toEqual(modele);
  });

  test('petit écran : bulle et « Annuler » restent visibles sous la barre de navigation', async ({ page }) => {
    await page.setViewportSize({ width: 1300, height: 640 });
    await ouvrir(page);
    // Bas de la grille en bas de l'écran : le haut du bloc de travail passe sous la barre.
    await page.evaluate(() => {
      const b = document.querySelector('#semaine-grille').getBoundingClientRect();
      window.scrollBy(0, b.top + 60);
    });
    await creneaux(page, TRAVAIL).first().focus();
    await page.keyboard.press('Enter');
    const nav = await page.locator('#tw-nav-bar').boundingBox();
    const bulle = await page.locator('#semaine-bulle').boundingBox();
    expect(bulle?.y).toBeGreaterThanOrEqual((nav?.y ?? 0) + (nav?.height ?? 0));
    await page.click('#semaine-bulle .semaine-jour[data-jour="sun"]');
    await expect(page.locator('#semaine-message')).toBeInViewport();
  });

  test('au doigt : armer amène la grille, « Terminé » désarme', async ({ browser }) => {
    const contexte = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 700 } });
    const page = await contexte.newPage();
    await ouvrir(page);
    const bouton = page.locator(`.semaine-source[data-uuid="${GREC}"] .semaine-choisir`);
    await bouton.tap();
    await expect(bouton).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#semaine-grille')).toBeInViewport({ ratio: 0.8 });
    const nav = await page.locator('#tw-nav-bar').boundingBox();
    const grille = await page.locator('#semaine-grille').boundingBox();
    expect(grille?.y).toBeGreaterThanOrEqual((nav?.y ?? 0) + (nav?.height ?? 0));
    await page.locator('.semaine-colonne[data-jour="wed"]').tap({ position: { x: 20, y: 300 } });
    await expect(creneaux(page, GREC)).toHaveCount(1);
    await page.locator('#semaine-fin').tap();
    await expect(bouton).toHaveAttribute('aria-pressed', 'false');
    await contexte.close();
  });
});

test.describe('Semaine type : est-ce réaliste ?', () => {
  test('temps : 20 h en dix semaines demandent 2 h par semaine', async ({ page }) => {
    await ouvrir(page);
    await expect(besoin(page, GREC)).toContainText('0 min posé sur 2 h');
    await expect(page.locator('#semaine-verdict')).toContainText('Il manque 2 h par semaine');
    await expect(page.locator('#semaine-verdict')).toHaveAttribute('data-etat', 'possible');
    await page.click(`.semaine-source[data-uuid="${GREC}"] .semaine-choisir`);
    await dessiner(page, 'sat', 9, 11);
    await expect(besoin(page, GREC)).toContainText('2 h posées sur 2 h');
    await expect(page.locator('#semaine-verdict')).toHaveAttribute('data-etat', 'tient');
  });

  test('pas la place : le manque dépasse le temps perso libre, même si le pro est libre', async ({ page }) => {
    await ouvrir(page, { goals: [objectif({ cible: 3000 })] });
    const v = page.locator('#semaine-verdict');
    await expect(v).toHaveAttribute('data-etat', 'impossible');
    await expect(v).toContainText('5 h');
    await expect(v).toContainText('3 h');
  });

  test('ce qui est déjà fait ne compte plus ; fréquence en séances', async ({ page }) => {
    await ouvrir(page, { goals: [
      objectif({ statut: { realise: 600 } }),
      objectif({ uuid: ORIENTATION, phrase: 'Orientation', nature: 'frequency', cible: 20,
                 creneaux: [c('sat', '09:00', '10:00')] })] });
    await expect(besoin(page, GREC)).toContainText('sur 1 h');
    await expect(besoin(page, ORIENTATION)).toContainText('1 séance posée sur 2');
  });

  test('livrable : travail estimé restant, et ce qui n’a pas de durée', async ({ page }) => {
    await ouvrir(page, { goals: [objectif({ uuid: SITE, phrase: 'Site en ligne', nature: 'deliverable',
      cible: null, tolerance: null, statut: { statut: 'non_calcule' },
      charge: { minutes: 1800, sans_duree: 4 } })] });
    await expect(besoin(page, SITE)).toContainText('sur 3 h');
    await expect(besoin(page, SITE)).toContainText('4 tâches sans durée');
  });

  test('un objectif perso posé sur le travail est signalé', async ({ page }) => {
    await ouvrir(page, { goals: [objectif({ creneaux: [c('mon', '09:00', '11:00')] })] });
    await expect(besoin(page, GREC)).toContainText('2 h sur « Travail »');
    await expect(page.locator('#semaine-verdict')).toHaveAttribute('data-etat', 'possible');
  });

  test('deux objectifs à la même heure sont signalés', async ({ page }) => {
    await ouvrir(page, { goals: [
      objectif({ creneaux: [c('sat', '09:00', '11:00')] }),
      objectif({ uuid: ORIENTATION, phrase: 'Orientation', creneaux: [c('sat', '10:00', '12:00')] })] });
    await expect(besoin(page, GREC)).toContainText('même heure que « Orientation »');
  });
});

test.describe('Semaine type : au fond du calendrier', () => {
  async function calendrier(page, { goals = [], blocs = [travail()] } = {}) {
    const etat = { lectures: 0, blocs };
    await page.clock.setFixedTime(MAINTENANT);
    await page.route('**/plan.json*', (r) => r.fulfill({ status: 404, body: '' }));
    await page.route('**/api/tasks*', (r) => r.fulfill({ json: { success: true, tasks: [] } }));
    await page.route('**/api/tasks/planned', (r) => r.fulfill({ json: { success: true, data: [] } }));
    await page.route('**/api/projects', (r) => r.fulfill({ json: { success: true, projects: [] } }));
    await page.route('**/api/contexts', (r) => r.fulfill({ json: [] }));
    await page.route('**/api/tags', (r) => r.fulfill({ json: { success: true, tags: [] } }));
    await page.route('**/api/semaine', (r) => {
      etat.lectures++;
      return r.fulfill({ json: { blocs: etat.blocs, objectifs: goals, illisibles: [], modele: [] } });
    });
    await page.goto('/calendar-planner.html');
    return etat;
  }
  /** Fond décodé de la n-ième colonne ('' sans fond). */
  const fond = (page, n) => page.locator('.toastui-calendar-column').nth(n)
    .evaluate((el) => decodeURIComponent(/** @type {HTMLElement} */(el).style.backgroundImage));

  test('les blocs sont en fond des bons jours, dans toutes les semaines, et se masquent', async ({ page }) => {
    await calendrier(page);
    await expect.poll(() => fond(page, 0)).toContain('Travail');
    expect(await fond(page, 5)).toBe('');
    await page.click('#next-btn');
    await expect.poll(() => fond(page, 4)).toContain('Travail');
    await page.click('.view-btn[data-view="day"]');
    await expect(page.locator('.toastui-calendar-column')).toHaveCount(1);
    await expect.poll(() => fond(page, 0)).toContain('Travail');
    await page.click('.view-btn[data-view="week"]');
    await expect.poll(() => fond(page, 4)).toContain('Travail');
    await page.locator('#filter-semaine-type').uncheck();
    await expect.poll(() => fond(page, 4)).toBe('');
    await page.reload();
    await expect(page.locator('#filter-semaine-type')).not.toBeChecked();
  });

  test('un objectif n’apparaît que pendant ses dates', async ({ page }) => {
    await calendrier(page, { goals: [objectif({ fin: '20270108T225959Z', creneaux: [c('tue', '18:00', '19:00')] })] });
    await expect.poll(() => fond(page, 1)).toContain('Grec');
    await page.click('#next-btn');
    await expect.poll(() => fond(page, 0)).toContain('Travail');
    expect(await fond(page, 1)).not.toContain('Grec');
  });

  test('un bloc ajouté dans l’autre onglet arrive sans recharger', async ({ page }) => {
    const etat = await calendrier(page, { blocs: [] });
    await expect.poll(() => etat.lectures).toBe(1);
    etat.blocs = [travail()];
    await page.evaluate(() => new Promise((fini) => {
      const f = document.createElement('iframe');
      f.src = '/nav.js'; // même origine, autre contexte : un onglet voisin
      f.onload = () => { // @ts-ignore
        new f.contentWindow.BroadcastChannel('semaine-type').postMessage('modifiee'); fini(null); };
      document.body.append(f);
    }));
    await expect.poll(() => fond(page, 0)).toContain('Travail');
  });
});
