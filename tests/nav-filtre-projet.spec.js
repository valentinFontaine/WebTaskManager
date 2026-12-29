// @ts-check
/**
 * Contrat : recherche floue dans le filtre « Projet » de la barre de nav
 * (demande du 2026-12-29). Avant : datalist du navigateur, sans lettres
 * eparses.
 *
 *   - `#tw-project` propose des `.project-suggestion` (ChampProjets.completer) ;
 *   - choisir une proposition applique le filtre ;
 *   - un projet existant ou un parent (« NPD ») est un filtre valable : Entree
 *     ne le remplace pas par un sous-projet.
 *
 * Reseau entierement stubbe : aucune commande Taskwarrior.
 */
const { test, expect } = require('@playwright/test');

const PROJETS = ['Maison.Cuisine', 'NPD.MRE.CPQ', 'NPD.Orion', 'Perso', 'Perso.Grec'];
const PAGES = ['/accueil.html', '/index.html', '/kanban.html', '/calendar-planner.html',
  '/graphe.html', '/vue-ensemble.html', '/revue.html', '/goals.html', '/import.html'];

async function ouvrir(page, chemin) {
  const appels = { projets: 0 };
  const taches = PROJETS.map((project, i) => ({
    id: i + 1, uuid: `u-${i}`, description: `Tache ${project}`, project,
    status: 'pending', tags: [], urgency: 1, entry: '20261201T080000Z',
  }));
  await page.route('**/api/**', (r) => r.fulfill({
    json: { success: true, tasks: [], data: [], contexts: [], tags: [], columns: ['todo'] },
  }));
  await page.route('**/api/tasks?**', (r) => r.fulfill({ json: { success: true, tasks: taches } }));
  await page.route('**/api/projects', (r) => {
    appels.projets++;
    r.fulfill({ json: { success: true, projects: PROJETS } });
  });
  await page.goto(chemin);
  await page.waitForLoadState('networkidle');
  return appels;
}

const filtre = (page) => page.evaluate(() => window.twNav.getState().project);
const propositions = (page) => page.locator('#tw-filter-bar .project-suggestion');

for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 700 }]) {
  test.describe(`${viewport.width} px`, () => {
    test.use({ viewport });
    for (const chemin of PAGES) {
      test(`${chemin} : lettres eparses, le choix applique le filtre`, async ({ page }) => {
        const appels = await ouvrir(page, chemin);
        const avant = appels.projets; // goals.html fait aussi le sien
        expect(avant).toBeGreaterThan(0);
        const champ = page.locator('#tw-project');
        await champ.pressSequentially('mrcp');
        await expect(propositions(page)).toHaveText(['NPD.MRE.CPQ']);
        // Lisible, et rien ne la recouvre.
        const vue = await propositions(page).evaluate((el) => {
          const b = el.getBoundingClientRect();
          const dessus = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
          const s = getComputedStyle(el.parentElement);
          return { dessus: el.contains(dessus), fond: s.backgroundColor, position: s.position };
        });
        expect(vue).toEqual({ dessus: true, fond: 'rgb(255, 255, 255)', position: 'absolute' });

        await propositions(page).click();
        await expect(champ).toHaveValue('NPD.MRE.CPQ');
        await expect(propositions(page)).toHaveCount(0);
        await expect.poll(() => filtre(page)).toBe('NPD.MRE.CPQ');
        expect(appels.projets, 'la recherche ne redemande pas la liste').toBe(avant);
      });
    }
  });
}

test('la liste des taches suit le projet choisi au clavier', async ({ page }) => {
  await ouvrir(page, '/index.html');
  await expect(page.locator('.task-card')).toHaveCount(PROJETS.length);
  const champ = page.locator('#tw-project');
  await champ.pressSequentially('mscu');
  await expect(page.locator('.project-suggestion--active')).toHaveText('Maison.Cuisine');
  await champ.press('Enter');
  await expect(page.locator('.task-card')).toHaveCount(1);
  // Le minuteur de saisie ne remet pas les lettres tapees.
  await page.waitForTimeout(400);
  expect(await filtre(page)).toBe('Maison.Cuisine');
});

test('un parent reste un filtre : Entree le garde, une fleche choisit', async ({ page }) => {
  await ouvrir(page, '/index.html');
  const champ = page.locator('#tw-project');
  await champ.pressSequentially('NPD');
  await expect(propositions(page)).toHaveText(['NPD.MRE.CPQ', 'NPD.Orion']);
  await expect(page.locator('.project-suggestion--active')).toHaveCount(0);
  await champ.press('Enter');
  await expect(propositions(page), 'Entree ferme la liste').toHaveCount(0);
  await expect.poll(() => filtre(page)).toBe('NPD');
  await expect(page.locator('.task-card')).toHaveCount(2);

  await champ.fill('');
  await champ.fill('NPD');
  await expect(propositions(page)).toHaveCount(2);
  await champ.press('ArrowDown');
  await champ.press('Enter');
  await expect.poll(() => filtre(page)).toBe('NPD.MRE.CPQ');
});

test('« Tout effacer » juste apres un choix vide le filtre', async ({ page }) => {
  await ouvrir(page, '/index.html');
  await page.locator('#tw-project').pressSequentially('mrcp');
  await propositions(page).click();
  await page.locator('#tw-clear-filters').click();
  await page.waitForTimeout(400);
  expect(await filtre(page)).toBe('');
  await expect(page.locator('#tw-project')).toHaveValue('');
});
