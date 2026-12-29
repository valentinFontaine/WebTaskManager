/**
 * Composant réutilisable pour l'édition de tâches
 * Unifie les formulaires entre index.html et calendar-planner.html
 */

class TaskEditor {
    constructor(options = {}) {
        this.options = {
            // Configuration par défaut
            showAllFields: true,
            priorityFormat: 'letters', // 'letters' (H/M/L) ou 'words' (high/medium/low)
            language: 'fr', // 'fr' ou 'en'
            modalId: 'task-editor-modal',
            inline: false, // Mode inline ou modal
            containerId: null, // ID du conteneur pour le mode inline
            ...options
        };
        
        this.currentTask = null;
        this.template = null;
        this.tags = [];             // puces affichées dans le champ Tags
        this.tagsValides = null;    // liste de docs/tags.md ; null tant qu'inconnue
        this.suggestionActive = -1;
        this.onSave = options.onSave || (() => {});
        this.onCancel = options.onCancel || (() => {});
        this.onSaveSuccess = options.onSaveSuccess || (() => {});
        this.onSaveError = options.onSaveError || (() => {});
        
        this.init();
    }
    
    init() {
        this.chargerTagsValides();
        if (this.options.inline) {
            this.createInlineContainer();
        } else {
            this.createModal();
            this.bindEvents();
        }
    }

    async chargerTagsValides() {
        // En tâche de fond : un échec laisse la liste inconnue, donc aucune
        // puce n'est signalée comme non valide.
        try {
            const response = await fetch('/api/tags');
            const data = await response.json();
            if (data && data.success && Array.isArray(data.tags)) {
                this.tagsValides = data.tags;
                this.afficherPuces();
            }
        } catch (error) {
            console.warn('Liste des tags indisponible:', error);
        }
    }

    createModal() {
        // Supprimer le modal existant s'il existe
        const existingModal = document.getElementById(this.options.modalId);
        if (existingModal) {
            existingModal.remove();
        }
        
        const modal = document.createElement('div');
        modal.id = this.options.modalId;
        modal.className = 'modal task-editor-modal';
        
        document.body.appendChild(modal);
        this.modal = modal;
        
        // Charger et appliquer le template
        this.loadTemplate().then(() => {
            if (this.template) {
                this.renderModal();
            }
        });
    }
    
    createInlineContainer() {
        const container = document.getElementById(this.options.containerId);
        if (!container) {
            console.error(`Container with id "${this.options.containerId}" not found`);
            return;
        }
        
        // Charger et appliquer le template
        this.loadTemplate().then(() => {
            if (this.template) {
                container.innerHTML = '';
                const templateContent = this.template.content.cloneNode(true);
                container.appendChild(templateContent);
                this.modal = container.querySelector('.modal-content');
                this.populateTemplate();
                this.bindEvents();
            }
        });
    }
    
    async loadTemplate() {
        try {
            const response = await fetch('task-editor-templates.html');
            const html = await response.text();
            
            const tempDiv = document.createElement('div');
            tempDiv.innerHTML = html;
            
            this.template = tempDiv.querySelector('#task-editor-template');
            if (!this.template) {
                console.error('Template task-editor-template non trouvé');
                return;
            }
            
            document.body.appendChild(this.template);
        } catch (error) {
            console.error('Erreur lors du chargement du template:', error);
        }
    }
    
    renderModal() {
        if (!this.template) return;
        
        const templateContent = this.template.content.cloneNode(true);
        this.modal.appendChild(templateContent);
        
        // Remplir les slots avec les textes appropriés
        this.populateTemplate();
        
        // Re-lier les événements après le rendu
        this.bindEvents();
    }
    
    populateTemplate() {
        const texts = this.getTexts();
        const priorityOptions = this.getPriorityOptions();
        
        // Remplir les slots de texte
        const slots = {
            'title': texts.addTask,
            'description-label': texts.description,
            'tags-label': texts.tags,
            'tags-placeholder': texts.tagsPlaceholder,
            'project-label': texts.project,
            'project-placeholder': texts.projectPlaceholder,
            'priority-label': texts.priority,
            'no-priority': texts.noPriority,
            'duration-label': texts.duration,
            'duration-placeholder': texts.durationPlaceholder,
            'due-label': texts.dueDate,
            'scheduled-label': texts.scheduled,
            'save-button': texts.save,
            'validate-button': texts.validate,
            'cancel-button': texts.cancel
        };
        
        // Remplir les slots
        Object.entries(slots).forEach(([name, value]) => {
            const slot = this.modal.querySelector(`slot[name="${name}"]`);
            if (slot) {
                slot.textContent = value;
            }
        });
        
        // Remplir les options de priorité
        const prioritySelect = this.modal.querySelector('#task-editor-priority');
        if (prioritySelect) {
            // Supprimer les options existantes (sauf la première option "None")
            while (prioritySelect.options.length > 1) {
                prioritySelect.remove(1);
            }
            
            // Ajouter les nouvelles options
            priorityOptions.forEach(option => {
                const opt = document.createElement('option');
                opt.value = option.value;
                opt.textContent = option.label;
                prioritySelect.appendChild(opt);
            });
        }
        
        // Gérer l'affichage des champs étendus
        this.toggleExtendedFields(this.options.showAllFields);
    }
    
    toggleExtendedFields(show) {
        const extendedFields = this.modal.querySelector('.extended-fields');
        const extendedDates = this.modal.querySelector('.extended-dates');
        
        if (extendedFields) extendedFields.style.display = show ? 'block' : 'none';
        if (extendedDates) extendedDates.style.display = show ? 'block' : 'none';
    }
    
    getTexts() {
        if (this.options.language === 'fr') {
            return {
                addTask: 'Ajouter une tâche',
                editTask: 'Modifier la tâche',
                description: 'Description',
                tags: 'Tags',
                tagsPlaceholder: 'Tags séparés par des virgules',
                project: 'Projet',
                projectPlaceholder: 'Nom du projet',
                priority: 'Priorité',
                noPriority: 'Aucune',
                duration: 'Durée',
                durationPlaceholder: 'ex: 30min, 1h30m, 2d',
                dueDate: 'Date d\'échéance',
                scheduled: 'Planifié',
                save: 'Sauvegarder',
                validate: 'Valider',
                cancel: 'Annuler'
            };
        } else {
            return {
                addTask: 'Add Task',
                editTask: 'Edit Task',
                description: 'Description',
                tags: 'Tags',
                tagsPlaceholder: 'Comma-separated tags',
                project: 'Project',
                projectPlaceholder: 'Project name',
                priority: 'Priority',
                noPriority: 'None',
                duration: 'Duration',
                durationPlaceholder: 'e.g., 30min, 1h30m, 2d',
                dueDate: 'Due Date',
                scheduled: 'Scheduled',
                save: 'Save Changes',
                validate: 'Save',
                cancel: 'Cancel'
            };
        }
    }
    
    getPriorityOptions() {
        if (this.options.priorityFormat === 'letters') {
            return [
                { value: 'H', label: this.options.language === 'fr' ? 'Élevée' : 'High' },
                { value: 'M', label: this.options.language === 'fr' ? 'Moyenne' : 'Medium' },
                { value: 'L', label: this.options.language === 'fr' ? 'Faible' : 'Low' }
            ];
        } else {
            return [
                { value: 'high', label: this.options.language === 'fr' ? 'Élevée' : 'High' },
                { value: 'medium', label: this.options.language === 'fr' ? 'Moyenne' : 'Medium' },
                { value: 'low', label: this.options.language === 'fr' ? 'Faible' : 'Low' }
            ];
        }
    }
    
    bindEvents() {
        // Vérifier que les éléments existent avant d'ajouter les événements
        const closeBtn = this.modal.querySelector('.task-editor-close');
        const cancelBtn = this.modal.querySelector('#task-editor-cancel');
        const form = this.modal.querySelector('#task-editor-form');
        
        if (closeBtn) {
            closeBtn.addEventListener('click', () => {
                this.hide();
            });
        }
        
        // Fermeture en cliquant à l'extérieur
        this.modal.addEventListener('click', (e) => {
            if (e.target === this.modal) {
                this.hide();
            }
        });
        
        if (cancelBtn) {
            cancelBtn.addEventListener('click', () => {
                this.hide();
                this.onCancel();
            });
        }
        
        // Événement de soumission du formulaire
        if (form) {
            form.addEventListener('submit', (e) => {
                e.preventDefault();
                this.handleSave();
            });
        }
        
        // Bouton du haut : hors du <form>, et `form="..."` viserait la première
        // modale de la page (les ids se répètent). requestSubmit garde la
        // validation du champ obligatoire.
        const validerBtn = this.modal.querySelector('.task-editor-valider');
        if (validerBtn && form) {
            validerBtn.addEventListener('click', () => form.requestSubmit());
        }

        this.bindTagsEvents();
        this.bindProjectEvents();

        // Échap pour fermer
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && this.modal.style.display === 'block') {
                this.hide();
            }
        });
    }
    
    /** Recherche floue des projets existants (champ-projets.js, chargé ici si la
     * page ne l'inclut pas). Sans lui, le champ reste une saisie libre. */
    bindProjectEvents() {
        const champ = this.modal.querySelector('#task-editor-project');
        const suggestions = this.modal.querySelector('.project-suggestions');
        if (!champ || !suggestions) return;
        const brancher = () => window.ChampProjets.completer({ champ, suggestions });
        if (window.ChampProjets) {
            brancher();
            return;
        }
        const script = document.createElement('script');
        script.src = 'champ-projets.js';
        script.onload = brancher;
        document.head.appendChild(script);
    }

    afficherErreur(message) {
        const zone = this.modal.querySelector('.task-editor-erreur');
        if (!zone) return;
        zone.textContent = message || '';
        zone.hidden = !message;
    }

    // --- Tags en puces ---

    static normaliserTag(texte) {
        return (texte || '').trim().replace(/^\+/, '').replace(/\s+/g, '');
    }

    getTags() {
        return [...this.tags];
    }

    ajouterTags(texte) {
        (texte || '').split(',').forEach(morceau => {
            const tag = TaskEditor.normaliserTag(morceau);
            if (tag && !this.tags.includes(tag)) this.tags.push(tag);
        });
        this.afficherPuces();
    }

    /** Reunion d'Outlook (`agendaId`) : date, duree, titre et tags `fixed`/`meeting`
     * appartiennent a Outlook. Le serveur les refuserait ; autant ne pas les proposer. */
    verrouillerAgenda(tache) {
        this.verrouAgenda = !!(tache && tache.agendaId);
        const form = this.modal.querySelector('#task-editor-form');
        if (!form) return;
        ['description', 'duration', 'scheduled'].forEach(nom => {
            const champ = form.querySelector('#task-editor-' + nom);
            if (champ) champ.disabled = this.verrouAgenda;
        });
        const note = form.querySelector('.task-editor-agenda');
        if (note) note.hidden = !this.verrouAgenda;
    }

    tagTenu(tag) {
        return !!this.verrouAgenda && ['fixed', 'meeting'].includes(tag);
    }

    retirerTag(tag) {
        if (this.tagTenu(tag)) return;
        this.tags = this.tags.filter(t => t !== tag);
        this.afficherPuces();
    }

    afficherPuces() {
        const conteneur = this.modal && this.modal.querySelector('.tags-puces');
        if (!conteneur) return;
        conteneur.innerHTML = '';
        this.tags.forEach(tag => {
            const puce = document.createElement('span');
            puce.className = 'tag-puce';
            puce.dataset.tag = tag;
            if (this.tagsValides && !this.tagsValides.includes(tag)) {
                puce.classList.add('tag-puce--non-valide');
                puce.title = 'Tag non documenté dans docs/tags.md';
            }
            const nom = document.createElement('span');
            nom.textContent = tag;
            const retirer = document.createElement('button');
            retirer.type = 'button';
            retirer.className = 'tag-puce-retirer';
            retirer.textContent = '×';
            retirer.setAttribute('aria-label', `Retirer ${tag}`);
            retirer.addEventListener('click', () => this.retirerTag(tag));
            puce.append(nom);
            if (!this.tagTenu(tag)) puce.append(retirer);
            conteneur.appendChild(puce);
        });
        this.afficherSuggestions();
    }

    suggestionsCourantes() {
        const champ = this.modal && this.modal.querySelector('#task-editor-tags');
        const saisie = champ ? champ.value.trim().replace(/^\+/, '').toLowerCase() : '';
        if (!saisie || !this.tagsValides) return [];
        return this.tagsValides
            .filter(t => t.toLowerCase().includes(saisie) && !this.tags.includes(t))
            .slice(0, 8);
    }

    afficherSuggestions() {
        const liste = this.modal && this.modal.querySelector('.tag-suggestions');
        if (!liste) return;
        const suggestions = this.suggestionsCourantes();
        if (this.suggestionActive >= suggestions.length) this.suggestionActive = -1;
        liste.innerHTML = '';
        suggestions.forEach((tag, i) => {
            const li = document.createElement('li');
            li.className = 'tag-suggestion';
            if (i === this.suggestionActive) li.classList.add('tag-suggestion--active');
            li.textContent = tag;
            // mousedown + preventDefault : le champ garde le focus
            li.addEventListener('mousedown', (e) => {
                e.preventDefault();
                this.choisirSuggestion(tag);
            });
            liste.appendChild(li);
        });
        liste.hidden = suggestions.length === 0;
    }

    choisirSuggestion(tag) {
        const champ = this.modal.querySelector('#task-editor-tags');
        if (champ) champ.value = '';
        this.suggestionActive = -1;
        this.ajouterTags(tag);
    }

    validerTexteEnCours(champ) {
        this.ajouterTags(champ.value);
        champ.value = '';
        this.suggestionActive = -1;
        this.afficherSuggestions();
    }

    bindTagsEvents() {
        const champ = this.modal.querySelector('#task-editor-tags');
        if (!champ) return;

        champ.addEventListener('input', () => {
            this.suggestionActive = -1;
            this.afficherSuggestions();
        });
        champ.addEventListener('focus', () => this.afficherSuggestions());
        champ.addEventListener('blur', () => {
            const liste = this.modal.querySelector('.tag-suggestions');
            if (liste) liste.hidden = true;
        });
        champ.addEventListener('keydown', (e) => {
            const suggestions = this.suggestionsCourantes();
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                if (!suggestions.length) return;
                e.preventDefault();
                this.suggestionActive = e.key === 'ArrowDown'
                    ? Math.min(this.suggestionActive + 1, suggestions.length - 1)
                    : Math.max(this.suggestionActive - 1, 0);
                this.afficherSuggestions();
            } else if (e.key === 'Enter') {
                if (this.suggestionActive >= 0 && suggestions[this.suggestionActive]) {
                    e.preventDefault();
                    this.choisirSuggestion(suggestions[this.suggestionActive]);
                } else if (champ.value.trim()) {
                    e.preventDefault();
                    this.validerTexteEnCours(champ);
                }
            } else if (e.key === ',') {
                e.preventDefault();
                this.validerTexteEnCours(champ);
            } else if (e.key === 'Backspace' && !champ.value && this.tags.length) {
                this.retirerTag(this.tags[this.tags.length - 1]);
            }
        });
    }

    show(task = null) {
        this.currentTask = task;
        
        // Assurer que le modal et le template sont chargés
        if (!this.modal || !this.template) {
            if (this.options.inline) {
                this.createInlineContainer();
            } else {
                this.createModal();
            }
            return;
        }
        
        const title = this.modal.querySelector('#task-editor-title');
        const texts = this.getTexts();
        
        if (task) {
            if (title) title.textContent = texts.editTask;
            this.populateForm(task);
        } else {
            if (title) title.textContent = texts.addTask;
            this.clearForm();
        }
        
        if (this.options.inline) {
            this.modal.style.display = 'block';
        } else {
            this.modal.style.display = 'block';
        }
        
        // Focus sur le premier champ
        setTimeout(() => {
            const descField = this.modal.querySelector('#task-editor-description');
            // Ne pas voler le focus à un champ déjà en cours de saisie
            if (descField && !this.modal.contains(document.activeElement)) descField.focus();
        }, 100);
    }
    
    showForTask(task) {
        this.show(task);
    }

    showForCreate(valeurs = {}) {
        // Mode CREATION avec pre-remplissage : currentTask reste null (donc
        // handleSave()/saveTask() suit la branche POST /api/task/add), mais
        // les champs sont pre-remplis depuis `valeurs` (ex: project pris de
        // l'etat de la nav).
        this.currentTask = null;

        // Assurer que le modal et le template sont chargés
        if (!this.modal || !this.template) {
            if (this.options.inline) {
                this.createInlineContainer();
            } else {
                this.createModal();
            }
            return;
        }

        const title = this.modal.querySelector('#task-editor-title');
        const texts = this.getTexts();

        if (title) title.textContent = texts.addTask;
        this.clearForm();
        this.populateForm(valeurs);

        if (this.options.inline) {
            this.modal.style.display = 'block';
        } else {
            this.modal.style.display = 'block';
        }

        // Focus sur le premier champ
        setTimeout(() => {
            const descField = this.modal.querySelector('#task-editor-description');
            // Ne pas voler le focus à un champ déjà en cours de saisie
            if (descField && !this.modal.contains(document.activeElement)) descField.focus();
        }, 100);
    }
    
    hide() {
        if (this.options.inline) {
            this.clearForm();
        } else {
            this.modal.style.display = 'none';
        }
        this.currentTask = null;
    }
    
    populateForm(task) {
        const form = this.modal.querySelector('#task-editor-form');
        if (!form) return;
        
        this.afficherErreur('');
        this.verrouillerAgenda(task); // avant les puces, qui en dependent

        // Champs de base
        const descField = form.querySelector('#task-editor-description');
        const priorityField = form.querySelector('#task-editor-priority');
        const durationField = form.querySelector('#task-editor-duration');
        
        if (descField) descField.value = task.description || '';
        if (priorityField) {
            // Convertir la priorité au format attendu par la liste déroulante
            const priorityValue = task.priority ?  task.priority : '';
            priorityField.value = priorityValue;
        }
        if (durationField) durationField.value = task.estTime || '';
        
        // Champs étendus si disponibles
        if (this.options.showAllFields) {
            const tagsField = form.querySelector('#task-editor-tags');
            const projectField = form.querySelector('#task-editor-project');
            const dueField = form.querySelector('#task-editor-due');
            const scheduledField = form.querySelector('#task-editor-scheduled');
            
            if (tagsField) {
                tagsField.value = '';
                this.tags = [];
                this.ajouterTags(Array.isArray(task.tags) ? task.tags.join(',') : (task.tags || ''));
            }
            if (projectField) projectField.value = task.project || '';
            if (dueField) dueField.value = this.formatDateForInput(task.due);
            if (scheduledField) scheduledField.value = this.formatDateForInput(task.scheduled);
        }
    }
    
    clearForm() {
        const form = this.modal.querySelector('#task-editor-form');
        if (form) form.reset();
        this.afficherErreur('');
        this.verrouillerAgenda(null);
        this.tags = [];
        this.suggestionActive = -1;
        this.afficherPuces();
    }
    
    handleSave() {
        const form = this.modal.querySelector('#task-editor-form');
        if (!form) return;
        
        const taskData = {
            description: form.querySelector('#task-editor-description').value,
            priority: form.querySelector('#task-editor-priority').value,
            duration: form.querySelector('#task-editor-duration').value
        };
        
        // Ajouter les champs étendus si disponibles
        if (this.options.showAllFields) {
            const tagsField = form.querySelector('#task-editor-tags');
            const projectField = form.querySelector('#task-editor-project');
            const dueField = form.querySelector('#task-editor-due');
            const scheduledField = form.querySelector('#task-editor-scheduled');
            
            // Toujours inclure les champs, même s'ils sont vides, pour permettre la suppression
            if (tagsField) {
                const tags = [...this.tags];
                tagsField.value.split(',').forEach(morceau => {
                    const tag = TaskEditor.normaliserTag(morceau);
                    if (tag && !tags.includes(tag)) tags.push(tag);
                });
                taskData.tags = tags;
            }
            if (projectField) {
                taskData.project = projectField.value; // Inclure même si vide
            }
            // Une date illisible n'est pas envoyee : Taskwarrior la refuserait
            // ou, pire, l'interpreterait autrement que l'utilisateur.
            for (const champ of [dueField, scheduledField]) {
                if (!champ) continue;
                const illisible = champ.value.trim() !== '' && !this.lireDateSaisie(champ.value);
                champ.setCustomValidity(illisible ? 'Date attendue au format jj/mm/aaaa hh:mm' : '');
                if (illisible) {
                    champ.reportValidity();
                    return;
                }
            }
            if (dueField) {
                taskData.due = dueField.value.trim(); // Inclure même si vide
            }
            if (scheduledField) {
                taskData.scheduled = scheduledField.value.trim(); // Inclure même si vide
            }
        }
        
        // Ajouter l'ID si on modifie une tâche existante
        if (this.currentTask) {
            taskData.id = this.currentTask.id;
            taskData.uuid = this.currentTask.uuid;
        }
        
        // Appeler la nouvelle méthode de sauvegarde
        this.saveTask(taskData, this.currentTask !== null);
    }
    
    async saveTask(taskData, isEdit) {
        // Un double appui ne doit pas créer deux tâches.
        if (this.enregistrementEnCours) return;
        this.enregistrementEnCours = true;
        this.afficherErreur('');
        try {
            const taskDataForAPI = this.prepareTaskDataForAPI(taskData, isEdit);
            if (this.verrouAgenda) {
                ['description', 'estTime', 'scheduled'].forEach(c => delete taskDataForAPI[c]);
            }
            if (isEdit && this.currentTask && this.currentTask.parent) {
                const portee = await this.choisirPortee(taskDataForAPI);
                if (!portee) return; // annule : la saisie reste ouverte
                taskDataForAPI.portee = portee;
            }
            const endpoint = isEdit ? `/api/task/${taskData.uuid}/modify` : '/api/task/add';
            const method = isEdit ? 'PUT' : 'POST';
            
            const response = await fetch(endpoint, {
                method,
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(taskDataForAPI)
            });
            
            const data = await response.json();
            
            if (data.success) {
                this.onSaveSuccess(data.task, isEdit);
                if (taskDataForAPI.portee === 'toutes') Recurrence.signalerSerie();
                this.hide();
            } else {
                const message = data.error || (isEdit ? 'Failed to update task' : 'Failed to add task');
                this.afficherErreur(message);
                this.onSaveError(message);
            }
        } catch (error) {
            this.afficherErreur('Network error: ' + error.message);
            this.onSaveError('Network error: ' + error.message);
        } finally {
            this.enregistrementEnCours = false;
        }
    }
    
    /**
     * Portee d'une modification d'occurrence recurrente ; null si l'utilisateur annule.
     * Une date ne vaut que pour l'occurrence : sans autre changement, pas de question.
     * « Toutes » retire de `donnees` les champs communs inchanges, pour ne pas ecraser ce
     * qu'une autre occurrence aurait de different.
     */
    async choisirPortee(donnees) {
        const avant = this.currentTask;
        const tags = (liste) => [...(liste || [])].sort().join(',');
        const communs = ['description', 'project', 'priority', 'estTime', 'tags']
            .filter((c) => c in donnees);
        const inchanges = communs.filter((c) => (c === 'tags'
            ? tags(donnees.tags) === tags(avant.tags)
            : (donnees[c] || '') === (avant[c] || '')));
        if (inchanges.length === communs.length) return 'occurrence';
        const portee = await Recurrence.demanderPortee('modify', avant);
        if (portee === 'toutes') inchanges.forEach((c) => delete donnees[c]);
        return portee;
    }

    prepareTaskDataForAPI(taskData, isEdit) {
        const preparedData = {
            description: taskData.description,
            tags: taskData.tags || [],
            // En edition, un champ vide doit etre envoye en chaine vide : c'est
            // ce que le backend lit comme « effacer » ; null signifie « ne pas toucher ».
            project: taskData.project || (isEdit ? '' : null),
            priority: taskData.priority || (isEdit ? '' : null),
            duration: taskData.duration || null
        };
        
        // Formater les dates si elles existent dans taskData (même si vides)
        // Utiliser 'in' pour détecter les champs intentionnellement vidés
        if ('due' in taskData) {
            preparedData.due = taskData.due ? this.formatDateForTask(taskData.due) : (isEdit ? '' : null);
        }
        if ('scheduled' in taskData) {
            preparedData.scheduled = taskData.scheduled ? this.formatDateForTask(taskData.scheduled) : (isEdit ? '' : null);
        }
        
        // Pour la modification, utiliser 'est' au lieu de 'duration'
        if (preparedData.duration) {
            preparedData.estTime = preparedData.duration;
            delete preparedData.duration;
        } else if (isEdit) {
            // Duree videe : chaine vide = effacer l'UDA (comme project/priority).
            preparedData.estTime = '';
            delete preparedData.duration;
        }
        
        return preparedData;
    }
    
    formatDateForTask(dateString) {
        // Le champ est saisi en heure locale du navigateur. On envoie
        // l'instant en UTC explicite (20261012T080000Z) : Taskwarrior lit une
        // date sans `Z` dans le fuseau du serveur, pas forcement le notre.
        if (!dateString) return '';
        const date = this.lireDateSaisie(dateString);
        if (!date) return dateString;
        return date.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/[-:]/g, '');
    }

    lireDateSaisie(texte) {
        // Format europeen jj/mm/aaaa, heure facultative hh:mm (ou hhhmm) sur
        // 24 h ; sans heure : minuit. Rend null si la date n'existe pas (31/02).
        const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2})[:hH](\d{2}))?$/.exec(texte.trim());
        if (!m) return null;
        const [jour, mois, annee, heure, minute] = [m[1], m[2], m[3], m[4] || 0, m[5] || 0].map(Number);
        if (heure > 23 || minute > 59) return null;
        const date = new Date(annee, mois - 1, jour, heure, minute);
        if (date.getFullYear() !== annee || date.getMonth() !== mois - 1 || date.getDate() !== jour) {
            return null;
        }
        return date;
    }

    formatDateForInput(dateString) {
        // Format TaskWarrior (20250131T055530Z) -> champ jj/mm/aaaa hh:mm, heure locale
        if (!dateString) return '';
        
        // Handle TaskWarrior format: 20250131T055530Z
        if (/^\d{8}T\d{6}Z$/.test(dateString)) {
            const year = dateString.substring(0, 4);
            const month = dateString.substring(4, 6);
            const day = dateString.substring(6, 8);
            const hour = dateString.substring(9, 11);
            const minute = dateString.substring(11, 13);
            const second = dateString.substring(13, 15);
            
            // Create ISO format string: YYYY-MM-DDTHH:MM:SSZ
            const isoString = `${year}-${month}-${day}T${hour}:${minute}:${second}Z`;
            return this.formatLocalForInput(new Date(isoString));
        }

        // Fallback for other date formats
        return this.formatLocalForInput(new Date(dateString));
    }

    formatLocalForInput(date) {
        // Heure LOCALE (toISOString() donnerait l'UTC), format europeen
        // jj/mm/aaaa hh:mm sur 24 h, relu par lireDateSaisie.
        if (isNaN(date.getTime())) return '';
        const p = (n) => String(n).padStart(2, '0');
        return `${p(date.getDate())}/${p(date.getMonth() + 1)}/${date.getFullYear()}`
            + ` ${p(date.getHours())}:${p(date.getMinutes())}`;
    }

    formatDurationString(durationString) {
        // Format TaskWarrior duration (e.g., "PT2H30M" or "2h30min") for display
        if (!durationString) return '';
        
        // Handle ISO 8601 duration format (PT2H30M)
        if (durationString.startsWith('PT')) {
            const match = durationString.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
            if (match) {
                const hours = parseInt(match[1] || 0);
                const minutes = parseInt(match[2] || 0);
                const seconds = parseInt(match[3] || 0);
                
                let result = '';
                if (hours > 0) result += `${hours}h `;
                if (minutes > 0) result += `${minutes}m `;
                if (seconds > 0) result += `${seconds}s`;
                
                return result.trim() || '0s';
            }
        }
        
        // Handle simple format (2h30min, 1.5h, etc.)
        return durationString;
    }
    
    // Méthode utilitaire pour convertir entre les formats de priorité
    static convertPriority(priority, fromFormat, toFormat) {
        const priorityMap = {
            'H': 'high',
            'M': 'medium', 
            'L': 'low',
            '': 'None', 
            'high': 'H',
            'medium': 'M',
            'low': 'L',
            'None': ''
        };
        
        if (fromFormat === toFormat) return priority;
        return priorityMap[priority] || priority;
    }
    
    // Méthode pour détruire le composant
    destroy() {
        if (this.modal) {
            if (this.options.inline) {
                this.modal.innerHTML = '';
            } else {
                this.modal.remove();
            }
        }
    }
}

// Export pour utilisation en module
if (typeof module !== 'undefined' && module.exports) {
    module.exports = TaskEditor;
}
