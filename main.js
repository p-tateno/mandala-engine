const {
	getFrontMatterInfo, parseYaml,
	ItemView,
	Menu,
	Modal,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	setIcon,
	TFile,
	TFolder,
} = require( 'obsidian' );

const VIEW_TYPE = 'mandala-engine-view';
const EXPLORER_VIEW_TYPE = 'mandala-engine-explorer-view';
const MANDALA_FOLDER = 'Mandala';
const CELL_ORDER = [ 4, 5, 6, 3, 0, 7, 2, 1, 8 ];
// Cluster a small, unshaded sample. Seed by population and distance so
// broad areas and distinctive accents both get a chance to be selected.
function photoPalette(pixels) {
	const bins = new Map();
	for (let i=0; i<pixels.length; i+=4) {
		if (pixels[i+3] < 128) continue;
		const key = (pixels[i] >> 4)*256 + (pixels[i+1] >> 4)*16 + (pixels[i+2] >> 4);
		const bin = bins.get(key) || {rgb:[0,0,0], n:0};
		bin.n++;
		for (let k=0;k<3;k++) bin.rgb[k]+=pixels[i+k];
		bins.set(key,bin);
	}
	const points = [...bins.values()].map(({rgb,n}) => ({rgb:rgb.map(x=>x/n),n}));
	if (!points.length) return [];
	const distance = (a,b) => (a[0]-b[0])**2 + 1.5*(a[1]-b[1])**2 + (a[2]-b[2])**2;
	function pick(pool, count, minDistance) {
		const result = [];
		while (result.length < count) {
			let best, score = 0;
			for (const point of pool) {
				const d = result.length ? Math.min(...result.map(c=>distance(c,point.rgb))) : 1;
				if (result.length && d < minDistance**2) continue;
				const value = d*Math.sqrt(point.n);
				if (value > score) { best=point.rgb; score=value; }
			}
			if (!best) break;
			result.push(best);
		}
		return result;
	}
	let groups = pick(points,10,12).map(rgb=>({rgb}));
	for (let pass=0;pass<5;pass++) {
		const sums = groups.map(()=>({rgb:[0,0,0],n:0}));
		for (const {rgb,n} of points) {
			let nearest=0, min=Infinity;
			groups.forEach((g,i)=>{
				const d=distance(rgb,g.rgb);
				if (d<min) { min=d; nearest=i; }
			});
			const sum=sums[nearest];
			sum.n+=n;
			for (let k=0;k<3;k++) sum.rgb[k]+=rgb[k]*n;
		}
		groups=sums.filter(g=>g.n).map(({rgb,n})=>({rgb:rgb.map(x=>x/n),n}));
	}
	const colors=pick(groups,5,38);
	// For nearly monochrome photos offer lighter and darker variants too.
	if (colors.length<3) {
		for (const tone of [0,255]) {
			const variant=colors[0].map(x=>x*0.65+tone*0.35);
			if (colors.every(c=>distance(c,variant)>30**2)) colors.push(variant);
		}
	}
	return colors.map(rgb=>'#'+rgb.map(x=>Math.round(x).toString(16).padStart(2,'0')).join(''));
}

function writePhoto(fm, key, path, scope) {
	if (path === undefined) return;
	if (path) fm[key+'_image'] = path;
	else delete fm[key+'_image'];
	if (key === 'mandala_0') {
		fm.mandala_0_full = !!path && !!scope?.full;
		return;
	}
	if (path && scope) fm[key+'_full'] = scope.full;
	else delete fm[key+'_full'];
	if (path && scope?.hidden) fm[key+'_hidden'] = true;
	else delete fm[key+'_hidden'];
}

const DEFAULT_SETTINGS = {
	publicFolder: '',
	cellColorMode: 'all-white',
	autoOpenRootNotes: true,
	themeMode: 'auto',
	colorSource: 'mandala',
	lightBackgroundColor: '#e3e3e3',
	lightCellColor: '#ffffff',
	lightGrayCellColor: '#f3f3f3',
	darkBackgroundColor: '#1c1e22',
	darkCellColor: '#2d3036',
	darkGrayCellColor: '#24272c',
};
const DEFAULT_BACKGROUND_COLOR = '#e3e3e3';
const DEFAULT_GRAY_CELL_COLOR = '#f3f3f3';
const DEFAULT_DARK_BACKGROUND_COLOR = '#1c1e22';
const DEFAULT_DARK_GRAY_CELL_COLOR = '#24272c';

class MandalaEngineSettingTab extends PluginSettingTab {
	constructor( app, plugin ) {
		super( app, plugin );
		this.plugin = plugin;
	}

	display() {
		const { containerEl } = this;
		containerEl.empty();
		containerEl.createEl( 'h2', { text: 'Mandala Engine' } );

		const folders = this.app.vault.getAllLoadedFiles()
			.filter(f => f instanceof TFolder && !f.isRoot() && !f.path.split('/').some(part => part.startsWith('.')))
			.map(f => f.path).sort();
		new Setting(containerEl)
			.setName('公開用フォルダ')
			.setDesc('指定したフォルダとその配下を公開用と表示します。子ノートの標準保存先は配下の Mandala です。ルートごとに変更できます。写真は Attachments に保存します。設定だけでは公開されません。変更後は再読み込みしてください。')
			.addDropdown(dropdown => {
				dropdown.addOption('', '指定しない');
				const current = this.plugin.settings.publicFolder;
				if (current && !folders.includes(current)) dropdown.addOption(current, current + '（未検出）');
				for (const path of folders) dropdown.addOption(path, path);
				dropdown.setValue(current).onChange(async value => {
					this.plugin.settings.publicFolder = value;
					await this.plugin.saveData(this.plugin.settings);
				});
			});

		new Setting( containerEl )
			.setName( 'デフォルトの外観' )
			.setDesc( 'Mandala側が「デフォルトから継承」の場合に使います。自動はObsidianの外観へ追従します。' )
			.addDropdown( ( dropdown ) => {
				dropdown
					.addOption( 'auto', '自動' )
					.addOption( 'light', 'ライト' )
					.addOption( 'dark', 'ダーク' )
					.setValue( this.plugin.settings.themeMode )
					.onChange( async ( value ) => {
						await this.plugin.setThemeMode( value );
					} );
			} );

		new Setting( containerEl )
			.setName( 'デフォルトのセル配色' )
			.setDesc( 'ノート側の配色が継承の場合に使います。中央セルは常に白です。' )
			.addDropdown( ( dropdown ) => {
				dropdown
					.addOption( 'all-white', 'すべて白' )
					.addOption( 'odd-gray', '1・3・5・7を薄いグレー' )
					.addOption( 'even-gray', '2・4・6・8を薄いグレー' )
					.setValue( this.plugin.settings.cellColorMode )
					.onChange( async ( value ) => {
						await this.plugin.setCellColorMode( value );
					} );
			} );

		new Setting( containerEl )
			.setName( '標準カラー' )
			.setDesc( 'Mandala独自色を使うか、Obsidianテーマの背景・セル・文字色に追従するかを選びます。個別に指定した色は優先されます。' )
			.addDropdown( ( dropdown ) => {
				dropdown
					.addOption( 'mandala', 'Mandala独自色' )
					.addOption( 'obsidian', 'Obsidianテーマに追従' )
					.setValue( this.plugin.settings.colorSource )
					.onChange( async ( value ) => {
						await this.plugin.setColorSource( value );
					} );
			} );

		containerEl.createEl( 'h3', { text: '標準カラー：ライト' } );
		this.addStandardColorSetting( containerEl, '背景', 'lightBackgroundColor' );
		this.addStandardColorSetting( containerEl, '通常セル', 'lightCellColor' );
		this.addStandardColorSetting( containerEl, 'グレーセル', 'lightGrayCellColor' );

		containerEl.createEl( 'h3', { text: '標準カラー：ダーク' } );
		this.addStandardColorSetting( containerEl, '背景', 'darkBackgroundColor' );
		this.addStandardColorSetting( containerEl, '通常セル', 'darkCellColor' );
		this.addStandardColorSetting( containerEl, 'グレーセル', 'darkGrayCellColor' );

		new Setting( containerEl )
			.setName( 'MandalaノートをMandala Engineで自動的に開く' )
			.setDesc( 'Mandalaフォルダ内のMandalaノートや既存のrootノートを開いたとき、同じタブをMandala表示へ切り替えます。' )
			.addToggle( ( toggle ) => {
				toggle
					.setValue( this.plugin.settings.autoOpenRootNotes )
					.onChange( async ( value ) => {
						await this.plugin.setAutoOpenRootNotes( value );
					} );
			} );
	}

	addStandardColorSetting( containerEl, name, settingKey ) {
		new Setting( containerEl )
			.setName( name )
			.addColorPicker( ( picker ) => {
				picker
					.setValue( this.plugin.settings[ settingKey ] )
					.onChange( async ( value ) => {
						await this.plugin.setStandardColor( settingKey, value );
					} );
			} );
	}
}

function paletteSections(panel, view, file, stopPreview) {
	const sections = {};
	if (view.paletteFile !== file) {
		view.paletteFile = file;
		view.paletteSection = null;
	}
	const update = () => {
		for (const [key, body] of Object.entries(sections)) {
			const expanded = key === view.paletteSection;
			body.hidden = !expanded;
			body.previousElementSibling.setAttr('aria-expanded', String(expanded));
		}
	};
	for (const [key, name, icon] of [
		['appearance', '外観と配色', 'palette'],
		['background', '背景色と写真', 'image'],
		['folder', 'フォルダと一覧', 'folder'],
		['publish', '公開設定', 'globe'],
	]) {
		const group = panel.createDiv('mandala-option-group');
		const toggle = group.createEl('button', {type:'button', cls:'mandala-option-toggle'});
		setIcon(toggle.createEl('span'), icon);
		toggle.createEl('span', {text:name});
		setIcon(toggle.createEl('span', {cls:'mandala-option-chevron'}), 'chevron-right');
		sections[key] = group.createDiv('mandala-option-body');
		toggle.onclick = () => {
			if (view.paletteSection === 'background') stopPreview();
			view.paletteSection = view.paletteSection === key ? null : key;
			update();
			panel.scrollTop = 0;
			if (toggle.offsetTop + toggle.offsetHeight > panel.clientHeight)
				panel.scrollTop = toggle.offsetTop;
		};
	}
	update();
	return sections;
}

function cellHeading(cell, text) {
	const heading = cell.createEl('h3', { text: text.replace(/<br\s*\/?>/gi, '\n') });
	heading.style.whiteSpace = 'pre-line';
	return heading;
}

class CreateMandalaModal extends Modal {
	constructor(view, source, position, values = {}) {
		super(view.app);
		this.view = view;
		this.source = source;
		this.path = source.path;
		this.position = position;
		this.values = values;
		this.session = view.editingInitial;
	}

	onOpen() {
		const {view, source, position, contentEl: el} = this;
		this.titleEl.setText('新しいマンダラフォルダを作成');
		const input = el.createEl('input', {type:'text', placeholder:'例：マンダラ', attr:{'aria-label':'マンダラフォルダの名前'}});
		input.style.width = '100%';
		input.value = this.values.title || '';
		const preview = el.createEl('p');
		const update = () => preview.setText('作成先　' + this.path.slice(0,this.path.lastIndexOf('/')+1) + (input.value.trim() || '名前') + '/index.md');
		input.oninput = update;
		update();
		el.createEl('p', {text:'子ノートもこのフォルダに保存します。' + (view.plugin.isSiteNote(source) ? '公開設定はオフです。' : '')});
		const error = el.createEl('p', {attr:{role:'alert'}});
		const actions = new Setting(el);
		const submit = async () => {
			if (this.busy) return;
			this.busy = true;
			input.disabled = true;
			actions.settingEl.hidden = true;
			try {
				if (source.path !== this.path || view.getCurrentFile() !== source || view.editingInitial !== this.session)
					throw Error('編集対象が変わりました。セルを開き直してください。');
				await view.plugin.createMandalaAt(source,position,input.value,this.values.summary);
			} catch (e) {
				error.setText(e.message);
				this.busy = false;
				actions.settingEl.hidden = false;
				input.disabled = false;
				input.focus();
				return;
			}
			this.close();
			if (this.session && view.editingInitial === this.session) {
				view.editingPosition = null;
				view.editingInitial = null;
				view.mobileEditingOrigin = null;
				view.editMode = false;
			}
			new Notice('マンダラフォルダを作成しました：' + input.value.trim());
			await view.plugin.refreshViews();
		};
		actions.addButton(b => b.setButtonText('キャンセル').onClick(() => this.close()));
		actions.addButton(b => b.setButtonText('作成').setCta().onClick(submit));
		input.onkeydown = event => {
			if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) {
				event.preventDefault();
				event.stopPropagation();
				void submit();
			}
		};
		input.focus();
	}
}

class PublishTreeModal extends Modal {
	constructor(plugin, root) {
		super(plugin.app);
		this.plugin = plugin;
		this.root = root;
	}

	async onOpen() {
		const el = this.contentEl;
		el.addClass('mandala-publish-tree');
		this.titleEl.setText('マンダラ全体の公開設定');
		const status = el.createEl('p', {text: '子ノートを確認中…'});
		try {
			const plan = await this.plugin.publishTree(this.root);
			const count = plan.filter(item => item.flag === true).length;
			status.setText(this.root.path + ' とその子孫、計' + plan.length + '件（公開対象 ' + count + '件、非公開・未設定 ' + (plan.length-count) + '件）');
			el.createEl('p', {text:'参照先は含みません。設定は次のPublishで反映されます。'});
			const details = el.createEl('details');
			details.createEl('summary', {text:'対象ノートを確認'});
			for (const item of plan) details.createEl('div', {text:item.path});
			const actions = new Setting(el);
			for (const flag of [true,false]) {
				const label = flag ? 'すべて公開対象にする' : 'すべて非公開にする';
				const changes = plan.filter(item => item.flag !== flag).length;
				actions.addButton(b => b.setButtonText(label).setDisabled(!changes).onClick(() => {
					actions.settingEl.remove();
					el.createEl('p', {text: label + '（変更 ' + changes + '件）' + (flag ? '' : '。公開済みのページが含まれると、安全のため次のPublishが停止します。')});
					const confirm = new Setting(el);
					confirm.addButton(c => c.setButtonText('キャンセル').onClick(() => this.close()));
					confirm.addButton(c => c.setButtonText('変更を確定').setCta().onClick(async () => {
						confirm.settingEl.remove();
						status.setText('変更中…');
						try {
							await this.plugin.applyPublishTree(this.root, plan, flag);
							new Notice(changes + '件の公開設定を変更しました。Webサイトはまだ変更されていません。');
							this.close();
						} catch (error) { status.setText(error.message); new Notice(error.message); }
					}));
				}));
			}
		} catch (error) { status.setText(error.message); }
	}
}

class ChildFolderModal extends Modal {
	constructor(plugin, root) {
		super(plugin.app);
		this.plugin = plugin;
		this.root = root;
	}

	onOpen() {
		const { plugin, root, contentEl } = this;
		const value = plugin.folderSetting(root);
		const prefix = plugin.isSiteNote(root) ? plugin.sitePrefix() : '';
		this.titleEl.setText('子ノートの保存先');
		contentEl.createEl('p', { text: 'このルートから新しく作る子・孫に適用します。既存のノートは移動しません。' });
		const mode = contentEl.createEl('select', { attr: { 'aria-label': '保存方法' } });
		for (const [key, label] of [['default','標準（Mandala）'], ['same','このノートと同じフォルダ'], ['path','フォルダを指定']]) {
			mode.createEl('option', { value: key, text: label });
		}
		mode.value = value === undefined ? 'default' : value === '.' ? 'same' : 'path';
		const custom = contentEl.createDiv();
		const list = custom.createEl('select', { attr: { 'aria-label': '既存のフォルダ' } });
		list.createEl('option', { value: '', text: 'フォルダを選択' });
		const paths = [];
		for (const item of plugin.app.vault.getAllLoadedFiles()) {
			if (!(item instanceof TFolder) || !item.path.startsWith(prefix)) continue;
			const path = item.path.slice(prefix.length);
			if (!path) continue;
			try {
				if (plugin.resolveChildFolder(root, path) === item.path) paths.push(path);
			} catch { /* Outside this root's permitted folders. */ }
		}
		for (const path of paths.sort((a,b) => a.localeCompare(b,'ja'))) {
			list.createEl('option', { value: path, text: path });
		}
		const create = custom.createEl('button', { type: 'button', text: '新規作成' });
		const input = custom.createEl('input', { type: 'text', placeholder: 'サンプル/作品名',
			attr: { 'aria-label': '保存先の相対パス' } });
		input.value = mode.value === 'path' ? String(value) : '';
		for (const field of [mode,list,input]) field.style.width = '100%';
		list.onchange = () => { input.value = list.value; };
		create.onclick = () => {
			input.value = list.value ? list.value + '/' : '';
			list.value = '';
			input.focus();
		};
		input.oninput = () => { list.value = ''; };
		custom.createEl('p', { text: '新規作成する場合は、' + (prefix || 'Vault直下') + ' からのパスを入力してください。保存時に作成します。' });
		const update = () => { custom.hidden = mode.value !== 'path'; };
		mode.onchange = update;
		update();
		if (prefix) contentEl.createEl('small', { text: '公開用の専用フォルダを変更する場合、既存の子ノートが旧フォルダに残っているとPublishで確認が必要になります。' });
		new Setting(contentEl).addButton(b => b.setButtonText('キャンセル').onClick(() => this.close()))
			.addButton(b => b.setButtonText('保存').setCta().onClick(async () => {
				b.setDisabled(true);
				try {
					const next = mode.value === 'default' ? undefined : mode.value === 'same' ? '.' : input.value.trim();
					await plugin.setChildFolder(root, next);
					this.close();
				} catch (error) {
					new Notice(error.message);
					b.setDisabled(false);
				}
			}));
	}
}

class DeleteLinkedFileModal extends Modal {
	constructor( app, plugin, file, connectionType, onUnlink ) {
		super( app );
		this.plugin = plugin;
		this.file = file;
		this.connectionType = connectionType;
		this.onUnlink = onUnlink;
	}

	onOpen() {
		const { contentEl } = this;
		const deletePlan = this.connectionType === 'child'
			? this.plugin.getMandalaBranchDeletePlan( this.file )
			: [];
		const deleteCount = deletePlan.length;
		contentEl.addClass( 'mandala-engine-delete-modal' );
		contentEl.createEl( 'h2', {
			text: deleteCount > 0
				? `Mandalaファイル${ deleteCount }件を削除しますか？`
				: '接続を解除しますか？',
		} );
		contentEl.createEl( 'p', {
			text: `「${ this.file.basename }」との接続を解除します。`,
		} );
		contentEl.createEl( 'p', {
			text: deleteCount > 0
				? `このセル以下のMandalaファイル${ deleteCount }件を、Obsidianのゴミ箱へ移動できます。通常のMarkdownファイルは削除しません。`
				: '通常のMarkdownファイルは削除せず、接続だけを解除します。',
		} );

		const actions = contentEl.createDiv( 'mandala-engine-delete-modal__actions' );
		const cancel = actions.createEl( 'button', { text: 'キャンセル' } );
		cancel.addEventListener( 'click', () => this.close() );

		const keep = actions.createEl( 'button', {
			text: 'ファイルを残す',
			cls: 'mod-cta',
		} );
		keep.addEventListener( 'click', async () => {
			cancel.disabled = true;
			keep.disabled = true;
			remove.disabled = true;
			await this.onUnlink();
			this.close();
		} );

		const remove = actions.createEl( 'button', {
			text: `${ deleteCount }件をゴミ箱へ移動`,
			cls: 'mod-warning',
		} );
		remove.disabled = deleteCount === 0;
		remove.addEventListener( 'click', async () => {
			cancel.disabled = true;
			keep.disabled = true;
			remove.disabled = true;
			await this.onUnlink();
			const removed = await this.plugin.trashMandalaBranch( deletePlan );
			if ( removed ) {
				this.close();
			} else {
				this.close();
			}
		} );
	}

	onClose() {
		this.contentEl.empty();
	}
}

class DeleteSharedFileModal extends Modal {
	constructor( app, plugin, file, onClear, onDeleted ) {
		super( app );
		this.plugin = plugin;
		this.file = file;
		this.onClear = onClear;
		this.onDeleted = onDeleted;
	}

	onOpen() {
		this.renderChoice();
	}

	renderChoice() {
		const { contentEl } = this;
		const sharedCells = this.plugin.getCellReferencesToPaths( [ this.file.path ] );
		contentEl.empty();
		contentEl.addClass( 'mandala-engine-delete-modal' );
		contentEl.createEl( 'h2', {
			text: '共有セルをどうしますか？',
		} );
		contentEl.createEl( 'p', {
			text: `「${ this.file.basename }」は${ sharedCells.length }か所のセルで使用されています。`,
		} );

		const actions = contentEl.createDiv( 'mandala-engine-delete-modal__actions' );
		const cancel = actions.createEl( 'button', { text: 'キャンセル' } );
		cancel.addEventListener( 'click', () => this.close() );
		const clear = actions.createEl( 'button', {
			text: 'このセルだけクリア',
			cls: 'mod-cta',
		} );
		clear.addEventListener( 'click', async () => {
			cancel.disabled = true;
			clear.disabled = true;
			remove.disabled = true;
			await this.onClear();
			this.close();
		} );
		const remove = actions.createEl( 'button', {
			text: 'すべて削除へ',
			cls: 'mod-warning',
		} );
		remove.addEventListener( 'click', () => this.renderDeleteConfirmation() );
	}

	renderDeleteConfirmation() {
		const { contentEl } = this;
		const deletePlan = this.plugin.getMandalaBranchDeletePlan( this.file );
		const plan = deletePlan.length ? deletePlan : [ this.file.path ];
		const sharedCells = this.plugin.getCellReferencesToPaths( [ this.file.path ] );
		contentEl.empty();
		contentEl.addClass( 'mandala-engine-delete-modal' );
		contentEl.createEl( 'h2', {
			text: '共有するすべてのセルから削除しますか？',
		} );
		contentEl.createEl( 'p', {
			text: `${ sharedCells.length }か所のセルから削除し、MDノートをObsidianのゴミ箱へ移動します。`,
		} );
		if ( plan.length > 1 ) {
			contentEl.createEl( 'p', {
				text: `このセル以下のMandalaファイル${ plan.length }件も削除されます。`,
			} );
		}
		const actions = contentEl.createDiv( 'mandala-engine-delete-modal__actions' );
		const back = actions.createEl( 'button', { text: '戻る' } );
		back.addEventListener( 'click', () => this.renderChoice() );
		const confirm = actions.createEl( 'button', {
			text: 'すべて削除',
			cls: 'mod-warning',
		} );
		confirm.addEventListener( 'click', async () => {
			back.disabled = true;
			confirm.disabled = true;
			const removed = await this.plugin.deleteSharedMandalaFiles( plan );
			if ( removed ) {
				await this.onDeleted();
			}
			this.close();
		} );
	}

	onClose() {
		this.contentEl.empty();
	}
}

class UnsavedChangesModal extends Modal {
	constructor( app, onSave, onDiscard ) {
		super( app );
		this.onSave = onSave;
		this.onDiscard = onDiscard;
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.addClass( 'mandala-engine-unsaved-modal' );
		contentEl.createEl( 'h2', { text: '変更を保存しますか？' } );
		contentEl.createEl( 'p', {
			text: 'セルのタイトルまたは要約文が変更されています。',
		} );

		const actions = contentEl.createDiv( 'mandala-engine-unsaved-modal__actions' );
		const save = actions.createEl( 'button', {
			text: '保存して終了',
			cls: 'mod-cta',
		} );
		save.addEventListener( 'click', async () => {
			save.disabled = true;
			const saved = await this.onSave();
			if ( saved ) {
				this.close();
			} else {
				save.disabled = false;
			}
		} );

		const discard = actions.createEl( 'button', { text: '保存せず終了' } );
		discard.addEventListener( 'click', async () => {
			await this.onDiscard();
			this.close();
		} );

		const continueEditing = actions.createEl( 'button', { text: '編集を続ける' } );
		continueEditing.addEventListener( 'click', () => this.close() );
	}

	onClose() {
		this.contentEl.empty();
	}
}

class AboutMandalaEngineModal extends Modal {
	constructor( app, plugin ) {
		super( app );
		this.plugin = plugin;
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.addClass( 'mandala-engine-about-modal' );

		const mark = contentEl.createDiv( 'mandala-engine-about-modal__mark' );
		mark.setAttr( 'role', 'img' );
		mark.setAttr( 'aria-label', 'Mandala Engine' );
		for ( let index = 0; index < 9; index += 1 ) {
			mark.createSpan( 'mandala-engine-about-modal__mark-cell' );
		}
		contentEl.createEl( 'h2', { text: 'About Mandala Engine' } );
		contentEl.createEl( 'p', {
			text: 'Think in 3×3. Move through ideas.',
			cls: 'mandala-engine-about-modal__tagline',
		} );
		const description = contentEl.createDiv( 'mandala-engine-about-modal__description' );
		description.createEl( 'span', {
			text: 'Mandala Engineは、ObsidianのMarkdownを土台に、',
		} );
		description.createEl( 'span', {
			text: '考えを3×3の空間で育て、つなぎ、',
		} );
		description.createEl( 'span', {
			text: '移動するための思考環境です。',
		} );
		contentEl.createEl( 'p', {
			text: 'Your notes stay yours — ordinary Markdown files in your vault.',
			cls: 'mandala-engine-about-modal__note',
		} );
		contentEl.createEl( 'small', {
			text: `Mandala Engine v${ this.plugin.manifest.version }`,
			cls: 'mandala-engine-about-modal__version',
		} );
	}

	onClose() {
		this.contentEl.empty();
	}
}

class MandalaExplorerView extends ItemView {
	constructor( leaf, plugin ) {
		super( leaf );
		this.plugin = plugin;
		this.sourcePath = '';
		this.rootPath = '';
		this.selectedPath = '';
		this.expandedPaths = new Set();
		this.renderTimer = null;
	}

	getViewType() {
		return EXPLORER_VIEW_TYPE;
	}

	getDisplayText() {
		return 'Mandala Explorer';
	}

	getIcon() {
		return 'list-tree';
	}

	getState() {
		return {
			sourcePath: this.sourcePath,
			rootPath: this.rootPath,
			selectedPath: this.selectedPath,
		};
	}

	async setState( state ) {
		this.sourcePath = state && state.sourcePath ? state.sourcePath : '';
		this.rootPath = state && state.rootPath ? state.rootPath : '';
		this.selectedPath = state && state.selectedPath ? state.selectedPath : '';
		await this.render();
	}

	setSourceFile( file, rootFile = null ) {
		if ( ! ( file instanceof TFile ) || ! this.plugin.isMandalaStructureFile( file ) ) {
			return;
		}
		const resolvedRoot = rootFile instanceof TFile
			? rootFile
			: this.plugin.getMandalaRootFile( file );
		if (
			this.sourcePath === file.path
			&& this.selectedPath === file.path
			&& resolvedRoot instanceof TFile
			&& this.rootPath === resolvedRoot.path
		) {
			return;
		}
		this.sourcePath = file.path;
		this.selectedPath = file.path;
		if ( resolvedRoot instanceof TFile ) {
			this.rootPath = resolvedRoot.path;
			this.expandedPaths.add( resolvedRoot.path );
			for ( const path of this.plugin.getParentTrack( file ) ) {
				this.expandedPaths.add( path );
			}
		}
		this.scheduleRender();
	}

	setSelectedFile( file ) {
		if ( ! ( file instanceof TFile ) || this.selectedPath === file.path ) {
			return;
		}
		this.selectedPath = file.path;
		this.scheduleRender();
	}

	scheduleRender() {
		if ( this.renderTimer ) {
			clearTimeout( this.renderTimer );
		}
		this.renderTimer = setTimeout( () => {
			this.renderTimer = null;
			void this.render();
		}, 60 );
	}

	async onOpen() {
		this.registerEvent( this.app.metadataCache.on( 'changed', () => this.scheduleRender() ) );
		this.registerEvent( this.app.vault.on( 'rename', () => this.scheduleRender() ) );
		this.registerEvent( this.app.vault.on( 'delete', () => this.scheduleRender() ) );
		this.registerEvent( this.app.workspace.on( 'active-leaf-change', ( leaf ) => {
			const view = leaf && leaf.view;
			if ( view instanceof MandalaEngineView && view.mode === 'main' ) {
				const trackRoot = view.track.length
					? this.app.vault.getAbstractFileByPath( view.track[ 0 ] )
					: null;
				this.plugin.setExplorerContext( view.getCurrentFile(), trackRoot, leaf );
				return;
			}
		} ) );
		const initialFile = this.plugin.getExplorerContextFile();
		if ( initialFile ) {
			this.setSourceFile( initialFile );
		}
		await this.render();
	}

	async onClose() {
		if ( this.renderTimer ) {
			clearTimeout( this.renderTimer );
			this.renderTimer = null;
		}
	}

	hasChildConnections( file ) {
		if ( ! ( file instanceof TFile ) ) {
			return false;
		}
		const cache = this.app.metadataCache.getFileCache( file );
		const frontmatter = cache && cache.frontmatter ? cache.frontmatter : {};
		for ( let position = 1; position <= 8; position += 1 ) {
			if ( this.plugin.cleanLink( frontmatter[ `mandala_${ position }` ] || '' ) ) {
				return true;
			}
		}
		return false;
	}

	getChildren( file ) {
		if ( ! ( file instanceof TFile ) ) {
			return [];
		}
		const cache = this.app.metadataCache.getFileCache( file );
		const frontmatter = cache && cache.frontmatter ? cache.frontmatter : {};
		const children = [];
		for ( let position = 1; position <= 8; position += 1 ) {
			const link = this.plugin.cleanLink( frontmatter[ `mandala_${ position }` ] || '' );
			if ( ! link ) {
				continue;
			}
			const linkedFile = this.app.metadataCache.getFirstLinkpathDest( link, file.path );
			if ( linkedFile instanceof TFile && linkedFile.extension === 'md' ) {
				children.push( {
					position,
					file: linkedFile,
					cellText: this.plugin.cellText(frontmatter, position, linkedFile),
					connectionType: this.plugin.getCellConnectionType(
						frontmatter,
						position,
						linkedFile
					),
				} );
			}
		}
		return children;
	}

	createNode( parent, entry, depth, activePath, visited, treePath ) {
		const { file, position = null } = entry;
		const cache = this.app.metadataCache.getFileCache( file );
		const frontmatter = cache && cache.frontmatter ? cache.frontmatter : {};
		const role = String( frontmatter.mandala_role || '' ).trim().toLowerCase();
		const isMandalaRoot = role === 'root' || this.plugin.isLegacyRootFile( file );
		const isMandala = position === null
			|| entry.connectionType !== 'reference'
			|| isMandalaRoot;
		const repeated = visited.has( file.path );
		const expandable = isMandala && ! repeated && this.hasChildConnections( file );
		const expanded = expandable && this.expandedPaths.has( file.path );
		const item = parent.createDiv( 'mandala-explorer__item' );
		const row = item.createDiv( {
			cls: `mandala-explorer__row${ file.path === activePath ? ' is-active' : '' }`,
		} );
		row.style.setProperty( '--mandala-explorer-indent', `${ depth * 16 }px` );

		const disclosure = row.createEl( 'button', {
			cls: `mandala-explorer__disclosure clickable-icon${ expandable ? '' : ' is-empty' }`,
			attr: {
				type: 'button',
				'aria-label': expanded ? '折りたたむ' : '展開する',
			},
		} );
		if ( expandable ) {
			setIcon( disclosure, expanded ? 'chevron-down' : 'chevron-right' );
			disclosure.addEventListener( 'click', ( event ) => {
				event.stopPropagation();
				if ( expanded ) {
					this.expandedPaths.delete( file.path );
				} else {
					this.expandedPaths.add( file.path );
				}
				void this.render();
			} );
		}

		if ( ! isMandala ) {
			const icon = row.createSpan( 'mandala-explorer__icon' );
			setIcon( icon, 'file-text' );
		}
		const title = row.createEl( 'span', {
			text: (entry.cellText?.title ?? this.plugin.getMandalaTitle( file )).replace(/<br\s*\/?>/gi, ' '),
			cls: 'mandala-explorer__title',
		} );
		if ( repeated ) {
			title.setAttr( 'aria-label', 'すでに表示済みのノート' );
			item.addClass( 'is-repeated' );
		}

		row.addEventListener( 'click', async () => {
			if ( isMandala ) {
				await this.plugin.openFileFromExplorer( file, treePath );
			} else {
				await this.plugin.openReferenceFromExplorer( file );
			}
		} );

		if ( ! expanded ) {
			return;
		}
		const nextVisited = new Set( visited );
		nextVisited.add( file.path );
		const children = item.createDiv( 'mandala-explorer__children' );
		for ( const child of this.getChildren( file ) ) {
			this.createNode(
				children,
				child,
				depth + 1,
				activePath,
				nextVisited,
				[ ...treePath, child.file.path ]
			);
		}
	}

	async render() {
		const container = this.containerEl.children[ 1 ];
		container.empty();
		container.addClass( 'mandala-explorer' );
		const header = container.createDiv( 'mandala-explorer__header' );
		header.createEl( 'strong', { text: 'Mandala Explorer' } );

		let sourceFile = this.sourcePath
			? this.app.vault.getAbstractFileByPath( this.sourcePath )
			: null;
		if ( ! ( sourceFile instanceof TFile ) ) {
			sourceFile = this.plugin.getExplorerContextFile();
		}
		if ( ! ( sourceFile instanceof TFile ) || ! this.plugin.isMandalaStructureFile( sourceFile ) ) {
			container.createEl( 'p', {
				text: 'マンダラを開くと、ここにツリーが表示されます。',
				cls: 'mandala-explorer__empty',
			} );
			return;
		}

		this.sourcePath = sourceFile.path;
		const savedRoot = this.rootPath
			? this.app.vault.getAbstractFileByPath( this.rootPath )
			: null;
		const rootFile = savedRoot instanceof TFile
			? savedRoot
			: this.plugin.getMandalaRootFile( sourceFile );
		this.expandedPaths.add( rootFile.path );
		const tree = container.createDiv( 'mandala-explorer__tree' );
		this.createNode(
			tree,
			{ file: rootFile },
			0,
			this.selectedPath || sourceFile.path,
			new Set(),
			[ rootFile.path ]
		);
	}
}

class MandalaEngineView extends ItemView {
	constructor( leaf, plugin ) {
		super( leaf );
		this.plugin = plugin;
		this.editMode = false;
		this.editingPosition = null;
		this.mode = 'sidebar';
		this.sourcePath = '';
		this.track = [];
		this.draggedCell = null;
		this.dragPreviewEl = null;
		this.dragEnterTimer = null;
		this.dragEnterTargetKey = '';
		this.dragNavigationInProgress = false;
		this.dragLastActivity = 0;
		this.suppressCellClick = false;
		this.paletteOpen = false;
		this.hoveredPosition = null;
		this.editingInitial = null;
		this.unsavedModalOpen = false;
		this.explicitOpenPending = false;
		this.backgroundImageDropBinding = null;
		this.containerClickBinding = null;
		this.forbiddenDragTargetCache = new Map();
		this.mobileTouchGesture = null;
		this.mobileClickSuppressUntil = 0;
		this.mobileClickSuppressTarget = '';
		this.mobileEditingOrigin = null;
		this.mobileEditorAnimating = false;
		this.displayMode = 'mandala';
		this.outlineExpandedPaths = new Set();
		this.outlineKnownRoots = new Set();
	}

	getViewType() {
		return VIEW_TYPE;
	}

	getDisplayText() {
		const file = this.getCurrentFile();
		return file
			? `Mandala - ${ this.plugin.getMandalaTitle( file ) }`
			: 'Mandala Engine';
	}

	getIcon() {
		return 'layout-grid';
	}

	getState() {
		return {
			mode: this.mode,
			sourcePath: this.sourcePath,
			track: this.track,
			displayMode: this.displayMode,
			outlineExpandedPaths: [ ...this.outlineExpandedPaths ],
			outlineKnownRoots: [ ...this.outlineKnownRoots ],
		};
	}

	async setState( state ) {
		const explicitOpen = Boolean( state && state.explicitOpen );
		this.mode = state && state.mode === 'main' ? 'main' : 'sidebar';
		this.sourcePath = state && state.sourcePath ? state.sourcePath : '';
		this.track = state && Array.isArray( state.track )
			? state.track.filter( ( path ) => typeof path === 'string' )
			: [];
		this.displayMode = state && state.displayMode === 'outline'
			? 'outline'
			: 'mandala';
		this.outlineExpandedPaths = new Set(
			state && Array.isArray( state.outlineExpandedPaths )
				? state.outlineExpandedPaths.filter( ( path ) => typeof path === 'string' )
				: []
		);
		this.outlineKnownRoots = new Set(
			state && Array.isArray( state.outlineKnownRoots )
				? state.outlineKnownRoots.filter( ( path ) => typeof path === 'string' )
				: []
		);
		if ( this.mode === 'main' && this.sourcePath ) {
			const currentIndex = this.track.indexOf( this.sourcePath );
			if ( currentIndex >= 0 ) {
				this.track = this.track.slice( 0, currentIndex + 1 );
			} else {
				this.track.push( this.sourcePath );
			}
			if ( ! explicitOpen && ! this.plugin.hasValidMandalaTrackRoot( this.track ) ) {
				const file = this.app.vault.getAbstractFileByPath( this.sourcePath );
				if ( file instanceof TFile ) {
					await this.plugin.restoreLeafAsMarkdown( this.leaf, file );
					return;
				}
			}
		}
		this.explicitOpenPending = explicitOpen;
		try {
			await this.render();
		} finally {
			this.explicitOpenPending = false;
		}
	}

	getCurrentFile() {
		if ( this.mode === 'main' && this.sourcePath ) {
			const file = this.app.vault.getAbstractFileByPath( this.sourcePath );
			return file instanceof TFile ? file : null;
		}

		return this.app.workspace.getActiveFile();
	}

	finalizeNavigation( file ) {
		this.app.workspace.setActiveLeaf( this.leaf, { focus: true } );
		const trackRoot = this.track.length
			? this.app.vault.getAbstractFileByPath( this.track[ 0 ] )
			: null;
		this.plugin.setExplorerContext( file, trackRoot, this.leaf );
		this.app.workspace.requestSaveLayout();
	}

	async navigateTo( file, viaSlot = 0 ) {
		if ( this.editingPosition !== null ) {
			return;
		}
		const source = this.getCurrentFile();
		if (viaSlot && source) {
			this.photoOrigins ??= new Map();
			this.photoOrigins.set(file.path, {from:source.path, slot:viaSlot});
		}
		if ( this.mode === 'main' ) {
			const existingIndex = this.track.indexOf( file.path );
			if ( existingIndex >= 0 ) {
				this.track = this.track.slice( 0, existingIndex + 1 );
			} else {
				this.track.push( file.path );
			}
			this.sourcePath = file.path;
			await this.render();
			this.finalizeNavigation( file );
			return;
		}

		await this.app.workspace.getLeaf( false ).openFile( file );
	}

	async navigateToTrack( file, track ) {
		if ( this.editingPosition !== null || this.mode !== 'main' ) {
			return;
		}
		const cleanTrack = Array.isArray( track )
			? track.filter( ( path ) => {
				const trackFile = this.app.vault.getAbstractFileByPath( path );
				return trackFile instanceof TFile && trackFile.extension === 'md';
			} )
			: [];
		this.track = cleanTrack.length ? cleanTrack : [ file.path ];
		this.sourcePath = file.path;
		await this.render();
		this.finalizeNavigation( file );
	}

	getOutlineChildren( file ) {
		if ( ! ( file instanceof TFile ) ) {
			return [];
		}
		const cache = this.app.metadataCache.getFileCache( file );
		const frontmatter = cache && cache.frontmatter ? cache.frontmatter : {};
		const children = [];
		for ( let position = 1; position <= 8; position += 1 ) {
			const link = this.plugin.cleanLink( frontmatter[ `mandala_${ position }` ] || '' );
			if ( ! link ) {
				continue;
			}
			const linkedFile = this.app.metadataCache.getFirstLinkpathDest( link, file.path );
			if ( ! ( linkedFile instanceof TFile ) || linkedFile.extension !== 'md' ) {
				continue;
			}
			children.push( {
				position,
				file: linkedFile,
				cellText: this.plugin.cellText(frontmatter, position, linkedFile),
				connectionType: this.plugin.getCellConnectionType(
					frontmatter,
					position,
					linkedFile
				),
			} );
		}
		return children;
	}

	async createOutlineNode( parent, entry, depth, activePath, visited, treePath ) {
		const { file, position = 0, connectionType = 'child' } = entry;
		const cache = this.app.metadataCache.getFileCache( file );
		const frontmatter = cache && cache.frontmatter ? cache.frontmatter : {};
		const role = String( frontmatter.mandala_role || '' ).trim().toLowerCase();
		const isRoot = position === 0;
		const isMandalaRoot = role === 'root' || this.plugin.isLegacyRootFile( file );
		const isMandala = isRoot
			|| connectionType !== 'reference'
			|| isMandalaRoot
			|| this.plugin.isMandalaStructureFile( file );
		const repeated = visited.has( file.path );
		const childEntries = isMandala && ! repeated
			? this.getOutlineChildren( file )
			: [];
		const expandable = childEntries.length > 0;
		const expanded = expandable && this.outlineExpandedPaths.has( file.path );
		const item = parent.createDiv( 'mandala-engine-outline__item' );
		const row = item.createDiv( {
			cls: `mandala-engine-outline__row${ file.path === activePath ? ' is-active' : '' }${ depth === 0 ? ' is-root' : '' }${ depth >= 2 ? ' is-depth-3-or-more' : '' }${ expandable ? ' is-expandable' : ' is-leaf' }`,
		} );
		row.style.setProperty( '--mandala-outline-depth', String( depth ) );
		const toggleExpanded = () => {
			if ( ! expandable ) {
				return;
			}
			if ( expanded ) {
				this.outlineExpandedPaths.delete( file.path );
			} else {
				this.outlineExpandedPaths.add( file.path );
			}
			this.app.workspace.requestSaveLayout();
			void this.render();
		};

		if ( expandable ) {
			const disclosure = row.createEl( 'button', {
				cls: 'mandala-engine-outline__disclosure clickable-icon',
				attr: {
					type: 'button',
					'aria-label': expanded ? '折りたたむ' : '展開する',
					'aria-expanded': expanded ? 'true' : 'false',
				},
			} );
			setIcon( disclosure, expanded ? 'chevron-down' : 'chevron-right' );
			disclosure.addEventListener( 'click', ( event ) => {
				event.preventDefault();
				event.stopPropagation();
				toggleExpanded();
			} );
		}

		const titleOptions = {
			text: (entry.cellText?.title ?? this.plugin.getMandalaTitle( file )).replace(/<br\s*\/?>/gi, ' '),
			cls: `mandala-engine-outline__title${ expandable ? ' is-expandable' : '' } is-mandala-navigable`,
		};
		const title = expandable
			? row.createEl( 'button', {
				...titleOptions,
				attr: {
					type: 'button',
					'aria-expanded': expanded ? 'true' : 'false',
				},
			} )
			: row.createSpan( titleOptions );
		title.addEventListener( 'click', async ( event ) => {
			if ( event.altKey ) {
				event.preventDefault();
				event.stopPropagation();
				this.displayMode = 'mandala';
				await this.navigateToTrack( file, treePath );
				return;
			}
			if ( expandable ) {
				event.preventDefault();
				event.stopPropagation();
				toggleExpanded();
			}
		} );
		if ( repeated ) {
			item.addClass( 'is-repeated' );
			title.setAttr( 'aria-label', 'すでに表示済みのノート' );
		}
		const summary = String(entry.cellText?.summary ?? frontmatter.mandala_summary ?? '').trim();
		if ( summary ) {
			row.createSpan( {
				text: summary,
				cls: 'mandala-engine-outline__summary',
			} );
		}
		const showsMarkdownIcon = (
			connectionType === 'reference'
			&& ! this.plugin.isMandalaStructureFile( file )
		) || await this.hasMarkdownBody( file );
		if ( showsMarkdownIcon ) {
			const open = row.createEl( 'button', {
				cls: 'mandala-engine-outline__file-open clickable-icon',
				attr: {
					type: 'button',
					'aria-label': 'Markdownを開く',
				},
			} );
			setIcon( open, 'file-text' );
			open.addEventListener( 'click', async ( event ) => {
				event.preventDefault();
				event.stopPropagation();
				await this.openMarkdownFile( file );
			} );
		}

		if ( ! expanded ) {
			return;
		}
		const nextVisited = new Set( visited );
		nextVisited.add( file.path );
		const children = item.createDiv( 'mandala-engine-outline__children' );
		for ( const child of childEntries ) {
			await this.createOutlineNode(
				children,
				child,
				depth + 1,
				activePath,
				nextVisited,
				[ ...treePath, child.file.path ]
			);
		}
	}

	async renderOutline( workspace, currentFile ) {
		const rootPath = this.track.length ? this.track[ 0 ] : '';
		const trackRoot = rootPath
			? this.app.vault.getAbstractFileByPath( rootPath )
			: null;
		const rootFile = trackRoot instanceof TFile
			? trackRoot
			: this.plugin.getMandalaRootFile( currentFile );
		if ( ! ( rootFile instanceof TFile ) ) {
			return;
		}
		if ( ! this.outlineKnownRoots.has( rootFile.path ) ) {
			this.outlineKnownRoots.add( rootFile.path );
			this.outlineExpandedPaths.add( rootFile.path );
		}
		const outline = workspace.createDiv( 'mandala-engine-outline' );
		await this.createOutlineNode(
			outline,
			{ file: rootFile, position: 0, connectionType: 'child' },
			0,
			currentFile.path,
			new Set(),
			[ rootFile.path ]
		);
	}

	showMandalaRootMenu( event, currentRoot ) {
		const rootFiles = this.plugin.getMandalaRootFiles();
		if ( ! rootFiles.length ) {
			new Notice( 'Mandalaルートが見つかりません。' );
			return;
		}

		const menu = new Menu();
		for ( const rootFile of rootFiles ) {
			menu.addItem( ( item ) => item
				.setTitle( this.plugin.getMandalaTitle( rootFile ) )
				.setChecked( rootFile.path === currentRoot.path )
				.onClick( async () => {
					if ( rootFile.path === currentRoot.path ) {
						return;
					}
					await this.navigateToTrack( rootFile, [ rootFile.path ] );
				} ) );
		}
		menu.showAtMouseEvent( event );
	}

	clearDragEnterTimer() {
		if ( this.dragEnterTimer ) {
			clearTimeout( this.dragEnterTimer );
			this.dragEnterTimer = null;
		}
		this.dragEnterTargetKey = '';
		for ( const target of this.containerEl.querySelectorAll( '.is-page-enter-target' ) ) {
			target.removeClass( 'is-page-enter-target' );
		}
	}

	scheduleDragNavigation( cell, linkedFile, sourceFile, position ) {
		if ( ! this.draggedCell || ! ( linkedFile instanceof TFile ) ) {
			return;
		}
		const targetKey = `${ sourceFile.path }::${ position }`;
		if ( this.dragEnterTargetKey === targetKey ) {
			return;
		}
		this.clearDragEnterTimer();
		this.dragEnterTargetKey = targetKey;
		this.dragEnterTimer = setTimeout( () => {
			if ( ! this.draggedCell || this.dragEnterTargetKey !== targetKey ) {
				return;
			}
			cell.style.setProperty( '--mandala-page-enter-duration', '900ms' );
			cell.addClass( 'is-page-enter-target' );
			this.dragEnterTimer = setTimeout( async () => {
				this.dragEnterTimer = null;
				this.dragEnterTargetKey = '';
				if ( ! this.draggedCell ) {
					return;
				}
				this.dragNavigationInProgress = true;
				this.draggedCell.crossPage = true;
				try {
					await this.navigateTo( linkedFile, position );
				} finally {
					this.dragLastActivity = Date.now();
					setTimeout( () => {
						this.dragNavigationInProgress = false;
					}, 120 );
					setTimeout( () => {
						if (
							this.draggedCell
							&& Date.now() - this.dragLastActivity > 1500
						) {
							this.clearCellDrag();
						}
					}, 1800 );
				}
			}, 900 );
		}, 1800 );
	}

	registerDragBackNavigation( cell, sourceFile, previousFile ) {
		if ( ! ( previousFile instanceof TFile ) ) {
			return;
		}
		cell.addEventListener( 'dragover', ( event ) => {
			if ( ! this.draggedCell ) {
				return;
			}
			this.dragLastActivity = Date.now();
			event.preventDefault();
			cell.addClass( 'is-reorder-target' );
			this.scheduleDragNavigation( cell, previousFile, sourceFile, 0 );
			if ( event.dataTransfer ) {
				event.dataTransfer.dropEffect = 'move';
			}
		} );
		cell.addEventListener( 'dragleave', () => {
			cell.removeClass( 'is-reorder-target' );
			const targetKey = `${ sourceFile.path }::0`;
			if ( this.dragEnterTargetKey === targetKey ) {
				this.clearDragEnterTimer();
			}
		} );
		cell.addEventListener( 'drop', ( event ) => {
			if ( ! this.draggedCell ) {
				return;
			}
			event.preventDefault();
			event.stopPropagation();
			this.clearCellDrag();
		} );
	}

	registerCenterCellDrag( cell, parentFile, parentPosition, centerFile ) {
		if (
			! ( parentFile instanceof TFile )
			|| ! ( centerFile instanceof TFile )
			|| parentPosition < 1
		) {
			return;
		}
		cell.setAttr( 'draggable', 'true' );
		cell.addEventListener( 'dragstart', ( event ) => {
			this.draggedCell = {
				sourcePath: parentFile.path,
				position: parentPosition,
				linkedPath: centerFile.path,
				fromCenter: true,
				shareMode: event.altKey,
			};
			this.dragLastActivity = Date.now();
			this.suppressCellClick = true;
			cell.addClass( 'is-reorder-source' );
			if ( event.dataTransfer ) {
				this.setRoundedCellDragImage( event, cell );
				event.dataTransfer.effectAllowed = 'copyMove';
				event.dataTransfer.setData(
					'application/x-mandala-cell',
					JSON.stringify( this.draggedCell )
				);
			}
		} );
		cell.addEventListener( 'dragend', () => {
			if (
				this.dragNavigationInProgress
				|| ( this.draggedCell && this.draggedCell.crossPage )
			) {
				this.deferCrossPageDragCleanup();
				return;
			}
			this.clearCellDrag();
		} );
	}

	setRoundedCellDragImage( event, cell ) {
		if ( ! event.dataTransfer || ! cell ) {
			return;
		}
		if ( this.dragPreviewEl ) {
			this.dragPreviewEl.remove();
			this.dragPreviewEl = null;
		}
		const rect = cell.getBoundingClientRect();
		if ( ! rect.width || ! rect.height ) {
			return;
		}
		const preview = cell.cloneNode( true );
		const ownerWindow = cell.ownerDocument.defaultView;
		const computedStyle = ownerWindow ? ownerWindow.getComputedStyle( cell ) : null;
		preview.removeAttribute( 'draggable' );
		preview.removeClass( 'is-reorder-source' );
		preview.addClass( 'mandala-engine-cell-drag-preview' );
		preview.style.width = `${ rect.width }px`;
		preview.style.height = `${ rect.height }px`;
		preview.style.position = 'fixed';
		preview.style.top = '-10000px';
		preview.style.left = '-10000px';
		preview.style.margin = '0';
		preview.style.opacity = '1';
		preview.style.transform = 'none';
		if ( computedStyle ) {
			preview.style.backgroundColor = computedStyle.backgroundColor;
			preview.style.backgroundImage = computedStyle.backgroundImage;
			preview.style.border = computedStyle.border;
			preview.style.borderRadius = computedStyle.borderRadius;
			preview.style.boxShadow = computedStyle.boxShadow;
			preview.style.color = computedStyle.color;
		}
		cell.ownerDocument.body.appendChild( preview );
		this.dragPreviewEl = preview;
		try {
			event.dataTransfer.setDragImage(
				preview,
				Math.round( rect.width / 2 ),
				Math.round( rect.height / 2 )
			);
		} catch ( error ) {
			console.debug( 'Mandala Engine custom drag image unavailable', error );
		}
	}

	clearCellDrag() {
		this.clearDragEnterTimer();
		this.draggedCell = null;
		if ( this.dragPreviewEl ) {
			this.dragPreviewEl.remove();
			this.dragPreviewEl = null;
		}
		this.forbiddenDragTargetCache.clear();
		for ( const source of this.containerEl.querySelectorAll( '.is-reorder-source' ) ) {
			source.removeClass( 'is-reorder-source' );
		}
		for ( const target of this.containerEl.querySelectorAll( '.is-reorder-target' ) ) {
			target.removeClass( 'is-reorder-target' );
		}
		setTimeout( () => {
			this.suppressCellClick = false;
		}, 0 );
	}

	deferCrossPageDragCleanup() {
		setTimeout( () => {
			if (
				this.draggedCell
				&& ! this.dragNavigationInProgress
				&& Date.now() - this.dragLastActivity > 1500
			) {
				this.clearCellDrag();
			}
		}, 1800 );
	}

	isMobileCellClickSuppressed( sourcePath, position ) {
		const target = `${ sourcePath }::${ position }`;
		if (
			Date.now() >= this.mobileClickSuppressUntil
			|| target !== this.mobileClickSuppressTarget
		) {
			return false;
		}
		this.mobileClickSuppressUntil = 0;
		this.mobileClickSuppressTarget = '';
		return true;
	}

	suppressMobileCellClick( sourcePath, position, duration = 750 ) {
		this.mobileClickSuppressUntil = Date.now() + duration;
		this.mobileClickSuppressTarget = `${ sourcePath }::${ position }`;
	}

	clearMobileTouchGesture() {
		const gesture = this.mobileTouchGesture;
		if ( gesture && gesture.timer ) {
			clearTimeout( gesture.timer );
		}
		this.mobileTouchGesture = null;
		const container = this.containerEl.children[ 1 ] || this.containerEl;
		container.removeClass( 'is-mobile-move-mode' );
		for ( const source of container.querySelectorAll( '.is-mobile-move-source' ) ) {
			source.removeClass( 'is-mobile-move-source' );
		}
		for ( const hint of container.querySelectorAll( '.mandala-engine-mobile-move-hint' ) ) {
			hint.remove();
		}
	}

	startMobileTouchGesture( cell, sourceFile, position, linkedFile ) {
		if (
			! ( sourceFile instanceof TFile )
			|| (!(linkedFile instanceof TFile) && !this.plugin.getCellSnapshot(sourceFile, position).image)
			|| position === 0
		) {
			return;
		}
		this.clearMobileTouchGesture();
		this.mobileTouchGesture = {
			sourcePath: sourceFile.path,
			position,
			linkedPath: linkedFile?.path || '',
		};
		const container = this.containerEl.children[ 1 ] || this.containerEl;
		container.addClass( 'is-mobile-move-mode' );
		cell.addClass( 'is-mobile-move-source' );
		const hint = container.createDiv( 'mandala-engine-mobile-move-hint' );
		hint.createEl( 'span', { text: '移動先のセルをタップ' } );
		const cancel = hint.createEl( 'button', {
			text: '取消',
			attr: { type: 'button' },
		} );
		cancel.addEventListener( 'click', ( event ) => {
			event.preventDefault();
			event.stopPropagation();
			this.clearMobileTouchGesture();
		} );
	}

	async handleMobileTouchTarget( targetFile, position, linkedFile ) {
		const gesture = this.mobileTouchGesture;
		if ( ! gesture ) {
			return false;
		}
		if (
			position === 0
			|| (
				targetFile.path === gesture.sourcePath
				&& position === gesture.position
			)
		) {
			this.clearMobileTouchGesture();
			return true;
		}
		if ( targetFile.path !== gesture.sourcePath ) {
			new Notice( '移動先は同じマンダラ内のセルを選んでください。' );
			this.clearMobileTouchGesture();
			return true;
		}
		const fromPosition = gesture.position;
		this.clearMobileTouchGesture();
		await this.plugin.swapCells(
			targetFile,
			fromPosition,
			position,
			Boolean( linkedFile )
		);
		return true;
	}

	confirmCellRemoval(file, position, linkedFile, connectionType) {
		const isSharedCell = connectionType !== 'reference' && this.plugin.isSharedMandalaFile( linkedFile );
		const finishEditing = async () => {
			this.editingPosition = null;
			this.editMode = false;
			this.editingInitial = null;
			this.mobileEditingOrigin = null;
			await this.render();
		};
		if ( isSharedCell ) {
			new DeleteSharedFileModal(
				this.app,
				this.plugin,
				linkedFile,
				async () => {
					await this.plugin.clearSharedCell(
						file,
						position,
						linkedFile,
						connectionType
					);
					await finishEditing();
				},
				finishEditing
			).open();
			return;
		}
		new DeleteLinkedFileModal(
			this.app,
			this.plugin,
			linkedFile,
			connectionType,
			async () => {
				this.editingPosition = null;
				this.editMode = false;
				this.editingInitial = null;
				this.mobileEditingOrigin = null;
				await this.plugin.clearCell( file, position );
			}
		).open();
	}

	showMobileCellMenu(cell, file, position, linkedFile, point) {
		const snapshot = this.plugin.getCellSnapshot(file, position);
		const current = () => cell.isConnected && this.getCurrentFile() === file
			&& this.editingPosition === null && !this.mobileTouchGesture
			&& JSON.stringify(this.plugin.getCellSnapshot(file, position)) === JSON.stringify(snapshot);
		const menu = new Menu();
		const action = (title, icon, run) => menu.addItem(item => {
			item.setTitle(title).setIcon(icon).onClick(() => {
				if (!current()) return;
				return run();
			});
		});
		action('編集', 'pencil', () => this.beginEditingFromCell(cell));
		if (!linkedFile && !snapshot.value && !snapshot.image) {
			action('新しいマンダラフォルダを作成', 'folder-plus', () =>
				new CreateMandalaModal(this, file, position).open());
		}
		if (linkedFile || snapshot.image) {
			action('移動', 'move', () => this.startMobileTouchGesture(cell, file, position, linkedFile));
		}
		action('背景画像', 'image', () => {
			// Open the picker within the iOS user gesture. Saving still requires the checkmark.
			const input = cell.ownerDocument.createElement('input');
			input.type = 'file';
			input.accept = 'image/jpeg,image/png,image/webp';
			input.onchange = async () => {
				const photo = input.files?.[0];
				if (!photo || !current()) return;
				try {
					const url = await this.prepareCellPhoto(photo, file);
					if (!current()) return;
					await this.beginEditingFromCell(cell);
					if (this.editingPosition !== position || this.getCurrentFile() !== file) return;
					this.photoDraft = {url};
					this.refreshPhotoPreview?.();
				} catch { new Notice('写真を読み込めません。JPEG・PNG・WebPを選んでください。'); }
			};
			input.click();
		});
		if (linkedFile || snapshot.image) {
			menu.addSeparator();
			action('削除', 'trash-2', () => {
				if (linkedFile) {
					this.confirmCellRemoval(file, position, linkedFile, snapshot.type);
					return;
				}
				const modal = new Modal(this.app);
				modal.contentEl.createEl('h3', {text:'セルから写真を外しますか？'});
				modal.contentEl.createEl('p', {text:'画像ファイルは残ります。'});
				modal.contentEl.createEl('button', {text:'キャンセル'}).onclick = () => modal.close();
				modal.contentEl.createEl('button', {text:'写真を外す', cls:'mod-warning'}).onclick = async () => {
					modal.close();
					if (!current()) return;
					await this.app.fileManager.processFrontMatter(file, fm => {
						const key = 'mandala_' + position + '_image';
						if (fm[key] === snapshot.image) writePhoto(fm, 'mandala_'+position, '', null);
					});
					await this.plugin.refreshViews();
				};
				modal.open();
			});
		}
		menu.showAtPosition(point);
	}

	registerMobileTouchInteraction(cell, sourceFile, position, linkedFile) {
		let timer = null;
		let held = false;
		let startX = 0, startY = 0;
		const cancel = () => {
			clearTimeout(timer);
			timer = null;
		};
		cell.addEventListener('touchstart', event => {
			cancel();
			held = false;
			if (event.touches.length !== 1 || this.editingPosition !== null || this.mobileTouchGesture) return;
			const touch = event.touches[0];
			startX = touch.clientX;
			startY = touch.clientY;
			timer = setTimeout(() => {
				timer = null;
				if (!cell.isConnected || this.getCurrentFile() !== sourceFile ||
					this.editingPosition !== null || this.mobileTouchGesture) return;
				held = true;
				this.suppressMobileCellClick(sourceFile.path, position);
				if (position === 0) this.beginEditingFromCell(cell);
				else this.showMobileCellMenu(cell, sourceFile, position, linkedFile, {x:startX, y:startY});
			}, 600);
		}, {passive:true});
		cell.addEventListener('touchmove', event => {
			const t = event.touches[0];
			if (!t || event.touches.length !== 1 || Math.hypot(t.clientX-startX,t.clientY-startY)>12) cancel();
		}, {passive:true});
		cell.addEventListener('touchend', event => {
			cancel();
			if (held && event.cancelable) event.preventDefault();
			held = false;
		}, {passive:false});
		cell.addEventListener('touchcancel', cancel, {passive:true});
		cell.addEventListener('contextmenu', event => {
			if (timer || held) event.preventDefault();
		});
	}

	isForbiddenDragTarget( targetMandalaFile ) {
		if ( ! this.draggedCell || ! ( targetMandalaFile instanceof TFile ) ) {
			return false;
		}
		const cacheKey = `${ this.draggedCell.sourcePath }::${ this.draggedCell.linkedPath }::${ targetMandalaFile.path }`;
		if ( this.forbiddenDragTargetCache.has( cacheKey ) ) {
			return this.forbiddenDragTargetCache.get( cacheKey );
		}
		const originalSourceFile = this.app.vault.getAbstractFileByPath(
			this.draggedCell.sourcePath
		);
		const draggedLinkedFile = this.draggedCell.linkedPath
			? this.app.vault.getAbstractFileByPath( this.draggedCell.linkedPath )
			: null;
		const forbidden = originalSourceFile instanceof TFile
			&& targetMandalaFile.path !== originalSourceFile.path
			&& draggedLinkedFile instanceof TFile
			&& this.plugin.isFileWithinMandalaBranch(
				targetMandalaFile,
				draggedLinkedFile
			);
		this.forbiddenDragTargetCache.set( cacheKey, forbidden );
		return forbidden;
	}

	folderNotes(index) {
		const cache = this.app.metadataCache;
		return (index.parent?.children || [])
			.filter(file => file instanceof TFile && file.extension === 'md' && file.path !== index.path)
			.map(file => {
				const fm = cache.getFileCache(file)?.frontmatter || {};
				const title = [fm.title, fm.mandala_title, file.basename]
					.find(t => typeof t === 'string' && t.trim()).trim().replace(/<br\s*\/?>/gi,' ');
				const stamp = String(fm.created || '').match(/^\d{4}-\d{2}-\d{2}/)?.[0]
					|| file.basename.match(/\d{4}-\d{2}-\d{2}/)?.[0];
				const date = stamp || this.plugin.getLocalDate(new Date(file.stat.ctime));
				const status = fm.private === true ? '非公開'
					: fm.draft === true || fm.publish === false ? '下書き'
					: fm.publish === true ? '公開対象' : '未設定';
				return {file, title, date, status};
			})
			.sort((a,b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title,'ja'));
	}

	renderFolderNotes() {
		const list = this.folderList;
		if (!list || !list.el.isConnected) return;
		const {el,index} = list;
		const rows = this.folderNotes(index);
		el.empty();
		el.createEl('h3', {text:'フォルダ内のノート（' + rows.length + '件）'});
		if (!rows.length) el.createEl('p', {text:'このフォルダにほかのノートはありません。'});
		for (const {file,title,date,status} of rows) {
			const row = el.createEl('button', {type:'button', cls:'mandala-note-row', attr:{title:file.path}});
			row.createEl('time', {text:date, attr:{datetime:date}});
			row.createEl('span', {cls:'mandala-note-title', text:title});
			const badge = row.createEl('span', {cls:'mandala-note-status', text:status});
			if (status === '公開対象') badge.addClass('is-target');
			row.onclick = () => this.openMarkdownFile(file);
		}
	}

	watchFolderNotes() {
		const schedule = (file, oldPath) => {
			const folder = this.folderList?.index.parent;
			if (!folder || file.extension !== 'md') return;
			if (file.parent !== folder && oldPath?.split('/').slice(0,-1).join('/') !==
				(folder.path === '/' ? '' : folder.path)) return;
			clearTimeout(this.folderListTimer);
			this.folderListTimer = setTimeout(() => this.renderFolderNotes(), 120);
		};
		const {vault,metadataCache} = this.app;
		for (const event of ['create','delete','rename']) {
			this.registerEvent(vault.on(event, (file, oldPath) => schedule(file,oldPath)));
		}
		this.registerEvent(metadataCache.on('changed', file => schedule(file)));
		this.register(() => clearTimeout(this.folderListTimer));
	}

	async openMarkdownFile( file ) {
		if ( ! ( file instanceof TFile ) ) {
			new Notice( 'Markdownファイルが見つかりません。' );
			return;
		}
		this.plugin.bypassNextRootAutoOpen( file );
		const leaf = this.app.workspace.getLeaf( true );
		await leaf.openFile( file );
		this.app.workspace.revealLeaf( leaf );
	}

	createReferenceTitle( cell, file, text ) {
		if ( ! ( file instanceof TFile ) ) {
			return null;
		}
		const title = cellHeading(cell, text);
		this.createMarkdownOpenButton( cell, file );
		return title;
	}

	createMarkdownOpenButton( cell, file ) {
		if ( ! ( file instanceof TFile ) ) {
			return null;
		}
		const open = cell.createEl( 'button', {
			cls: 'mandala-engine-cell__reference-open clickable-icon',
			attr: {
				'aria-label': 'Markdownを開く',
				draggable: 'false',
				type: 'button',
			},
		} );
		setIcon( open, 'file-text' );
		open.addEventListener( 'mousedown', ( event ) => event.stopPropagation() );
		open.addEventListener( 'dragstart', ( event ) => event.preventDefault() );
		open.addEventListener( 'click', async ( event ) => {
			event.preventDefault();
			event.stopPropagation();
			await this.openMarkdownFile( file );
		} );
		return open;
	}

	async hasMarkdownBody( file ) {
		if ( ! ( file instanceof TFile ) || file.extension !== 'md' ) {
			return false;
		}
		try {
			const content = await this.app.vault.cachedRead( file );
			const body = content.replace(
				/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/,
				''
			);
			return body.trim().length > 0;
		} catch ( error ) {
			console.error( 'Mandala Engine body check failed:', error );
			return false;
		}
	}

	isShortCellSummary( value ) {
		const summary = String( value || '' ).trim();
		const visualLength = Array.from( summary ).reduce( ( total, character ) => (
			total + ( /[\u0000-\u00ff\uff61-\uff9f]/.test( character ) ? 0.5 : 1 )
		), 0 );
		return summary.length > 0
			&& ! /[\r\n]/.test( summary )
			&& visualLength <= 12;
	}

	isFileLinkedFromCurrentMandala( linkedFile ) {
		const currentFile = this.getCurrentFile();
		if ( ! ( currentFile instanceof TFile ) || ! ( linkedFile instanceof TFile ) ) {
			return false;
		}
		const cache = this.app.metadataCache.getFileCache( currentFile );
		const frontmatter = cache && cache.frontmatter ? cache.frontmatter : {};
		for ( let position = 1; position <= 8; position += 1 ) {
			const link = this.plugin.cleanLink( frontmatter[ `mandala_${ position }` ] || '' );
			if ( ! link ) {
				continue;
			}
			const candidate = this.app.metadataCache.getFirstLinkpathDest(
				link,
				currentFile.path
			);
			if ( candidate instanceof TFile && candidate.path === linkedFile.path ) {
				return true;
			}
		}
		return false;
	}

	handleOptionReturn(event) {
		if (!event.altKey || event.shiftKey || event.metaKey || event.ctrlKey ||
			event.isComposing || event.keyCode === 229) return false;
		if (event.key !== 'Enter' && event.code !== 'Enter' &&
			event.code !== 'NumpadEnter' && event.keyCode !== 13) return false;
		event.preventDefault();
		event.stopPropagation();
		if (!event.repeat) void this.saveCurrentEditing();
		return true;
	}

	bindCellEditorKeys(title, summary) {
		const onKey = event => {
			if (this.handleOptionReturn(event)) return;
			if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
			if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return;
			const from = event.shiftKey ? summary : title;
			if (event.currentTarget !== from) return;
			event.preventDefault();
			event.stopPropagation();
			(event.shiftKey ? title : summary).focus();
		};
		title.addEventListener('keydown', onKey);
		summary.addEventListener('keydown', onKey);
	}

	getEditorValues() {
		if ( this.editingPosition === null ) {
			return null;
		}
		const cell = this.containerEl.querySelector(
			`.mandala-engine-cell[data-position="${ this.editingPosition }"]`
		);
		const title = cell && cell.querySelector( '.mandala-engine-cell__note-editor' );
		const summary = cell && cell.querySelector( '.mandala-engine-cell__summary-editor' );
		return title && summary
			? { title: title.innerText.trim().replace(/\r?\n/g, '<br>'), summary: summary.innerText.trim() }
			: null;
	}

	async beginEditing( position, title, summary ) {
		if ( this.editingPosition !== null ) {
			return;
		}
		this.clearMobileTouchGesture();
		this.editMode = true;
		this.editingPosition = position;
		this.photoDraft = null;
		this.editingInitial = {
			title: String( title || '' ).trim(),
			summary: String( summary || '' ).trim(),
		};
		this.paletteOpen = false;
		await this.render();
		this.animateMobileEditorEntry( position );
		const editor = this.containerEl.querySelector(
			`.mandala-engine-cell[data-position="${ position }"] .mandala-engine-cell__note-editor`
		);
		if ( editor ) {
			editor.focus();
		}
	}

	async beginEditingFromCell( cell ) {
		if ( ! cell || cell.dataset.canEdit !== 'true' ) {
			return;
		}
		const origin = cell.getBoundingClientRect();
		this.mobileEditingOrigin = {
			left: origin.left,
			top: origin.top,
			width: origin.width,
			height: origin.height,
		};
		await this.beginEditing(
			Number( cell.dataset.position ),
			cell.dataset.editTitle || '',
			cell.dataset.editSummary || ''
		);
	}

	animateMobileEditorEntry( position ) {
		const container = this.containerEl.children[ 1 ];
		const grid = this.containerEl.querySelector( '.mandala-engine-grid' );
		const cell = this.containerEl.querySelector(
			`.mandala-engine-cell.is-editing[data-position="${ position }"]`
		);
		if ( ! container || ! grid || ! cell || ! this.mobileEditingOrigin ) {
			return;
		}
		const view = cell.ownerDocument.defaultView;
		if ( ! view || view.innerWidth > 480 ) {
			return;
		}
		const gridRect = grid.getBoundingClientRect();
		const target = cell.getBoundingClientRect();
		if ( ! gridRect.width || ! target.width || ! target.height ) {
			return;
		}
		const scale = Math.min( 2.3, Math.max( 2.05, view.innerWidth / target.width * 0.68 ) );
		const targetCenterX = target.left + target.width / 2;
		const targetCenterY = target.top + target.height / 2;
		const desiredCenterX = view.innerWidth / 2;
		const desiredCenterY = 440;
		grid.style.setProperty( '--mandala-editor-grid-scale', String( scale ) );
		grid.style.setProperty(
			'--mandala-editor-grid-x',
			`${ desiredCenterX - targetCenterX }px`
		);
		grid.style.setProperty(
			'--mandala-editor-grid-y',
			`${ desiredCenterY - targetCenterY }px`
		);
		grid.style.setProperty(
			'--mandala-editor-grid-origin-x',
			`${ targetCenterX - gridRect.left }px`
		);
		grid.style.setProperty(
			'--mandala-editor-grid-origin-y',
			`${ targetCenterY - gridRect.top }px`
		);
		requestAnimationFrame( () => {
			requestAnimationFrame( () => {
				container.addClass( 'is-mobile-grid-zoomed' );
			} );
		} );
	}

	async animateMobileEditorExit() {
		if ( this.mobileEditorAnimating || ! this.mobileEditingOrigin ) {
			return;
		}
		const container = this.containerEl.children[ 1 ];
		if ( ! container || ! container.hasClass( 'is-mobile-grid-zoomed' ) ) {
			return;
		}
		this.mobileEditorAnimating = true;
		const active = this.containerEl.ownerDocument.activeElement;
		if ( active && typeof active.blur === 'function' ) {
			active.blur();
		}
		container.removeClass( 'is-mobile-grid-zoomed' );
		await new Promise( ( resolve ) => setTimeout( resolve, 320 ) );
		this.mobileEditorAnimating = false;
	}

	// Keep placement photos on the source note, even when edited from the center.
	photoTarget(file, position) {
		const read = (owner, slot) => {
			const fm = this.app.metadataCache.getFileCache(owner)?.frontmatter || {};
			const key = 'mandala_'+slot;
			return {owner, slot, key, link:fm[key], path:fm[key+'_image'],
				full:fm[key+'_full'] === true, hidden:fm[key+'_hidden'] === true,
				explicit:typeof fm[key+'_full'] === 'boolean' || fm[key+'_hidden'] === true};
		};
		const own = read(file, position);
		if (position) return own;
		const origin = this.photoOrigins?.get(file.path);
		const from = this.mode === 'main' ? this.track[this.track.length-2] : origin?.from;
		const parent = from && this.app.vault.getAbstractFileByPath(from);
		if (!(parent instanceof TFile) || this.plugin.isSiteNote(parent) !== this.plugin.isSiteNote(file)) return own;
		let slot = origin?.from === from ? origin.slot : 0;
		if (!slot || this.app.metadataCache.getFirstLinkpathDest(this.plugin.cleanLink(read(parent,slot).link || ''),from)?.path !== file.path)
			slot = this.plugin.findCellPositionLinkingTo(parent,file);
		if (!(slot > 0)) return own;
		const entry = read(parent,slot);
		return own.path && !(entry.path && entry.explicit) ? own : entry;
	}

	async savePlacement(target, path, scope) {
		const {owner,slot,key,link} = target;
		await this.app.fileManager.processFrontMatter(owner, fm => {
			if (slot && fm[key] !== link) throw Error('Photo link changed');
			if (path) this.plugin.ensureIndependentRole(fm);
			writePhoto(fm,key,path,scope);
		});
		await this.plugin.waitForFileMetadata(owner, fm =>
			(fm[key+'_image'] || '') === path && !!fm[key+'_full'] === !!(path && scope?.full)
			&& !!fm[key+'_hidden'] === !!(path && scope?.hidden));
	}

	async choosePhotoScope(target, position, initial = target, creating = false) {
		if (target.slot && !target.link && !creating) return undefined;
		return new Promise(resolve => {
			const modal = new Modal(this.app);
			let result = null;
			modal.onClose = () => resolve(result);
			modal.onOpen = () => {
				const box = modal.contentEl;
				box.createEl('h3', {text:'背景画像の表示'});
				const toggle = (label, checked) => {
					const row = box.createEl('label');
					row.style.display = 'block';
					row.style.marginBottom = '1em';
					const input = row.createEl('input', {attr:{type:'checkbox'}});
					input.checked = checked;
					row.createSpan({text:' '+label});
					return input;
				};
				const show = target.slot > 0 && toggle(position ? 'このセルで写真を表示' : '上の階層のセルで写真を表示', !initial.hidden);
				const full = toggle(position ? '移動先の9セル全体に表示' : 'このマンダラの9セル全体に表示', initial.full);
				box.createEl('p',{text:'9セル表示をオフにすると中央だけに表示します。周囲のセルの写真やリンクは残ります。'});
				if (target.slot) box.createEl('p',{text:'設定の保存先：'+target.owner.basename+' のセル '+target.slot});
				box.createEl('button',{text:'キャンセル'}).onclick = () => modal.close();
				box.createEl('button',{text:'決定',cls:'mod-cta'}).onclick = () => {
					result = {full:full.checked, hidden:!!show && !show.checked};
					modal.close();
				};
			};
			modal.open();
		});
	}

	photoSources(file, background) {
		const target = this.photoTarget(file,0);
		const fm = this.app.metadataCache.getFileCache(file)?.frontmatter || {};
		const images = new Map();
		const add = (path,label) => {
			const prefix = this.cellPhotoFolder(file)+'/';
			if (typeof path !== 'string' || !path.startsWith(prefix) ||
				!/^mandala-[a-f0-9]{64}\.jpg$/.test(path.slice(prefix.length))) return;
			const image = this.app.vault.getAbstractFileByPath(path);
			if (image instanceof TFile && !images.has(image)) images.set(image,label);
		};
		add(target.path,target.full ? '9セル全体' : '中央');
		if (!target.full || !images.size) {
			const labels = ['中央','下','左下','左','左上','上','右上','右','右下'];
			for (const slot of CELL_ORDER) {
				const key = 'mandala_'+slot;
				if (slot && !fm[key+'_hidden']) add(fm[key+'_image'],labels[slot]);
			}
		}
		if (background instanceof TFile && /^(jpg|jpeg|png|webp|gif|avif)$/i.test(background.extension)
			&& !images.has(background)) images.set(background,'背景画像');
		return [...images];
	}

	async extractPhotoColors(image, doc) {
		const bytes = await this.app.vault.readBinary(image);
		const url = URL.createObjectURL(new Blob([bytes],{type:'image/'+image.extension.replace(/^jpg$/i,'jpeg').toLowerCase()}));
		try {
			const img = doc.createElement('img');
			img.src = url;
			await img.decode();
			const canvas = doc.createElement('canvas');
			canvas.width = canvas.height = 80;
			const ctx = canvas.getContext('2d');
			ctx.drawImage(img,0,0,80,80);
			return photoPalette(ctx.getImageData(0,0,80,80).data);
		} finally { URL.revokeObjectURL(url); }
	}

	addPhotoPalette(panel,container,file,background,picker) {
		const sources = this.photoSources(file,background);
		const toggle = panel.createEl('button',{text:'写真から色を選ぶ'});
		const area = panel.createDiv();
		area.hidden = true;
		const original = picker.value;
		const property = '--mandala-background-color';
		const previous = container.style.getPropertyValue(property);
		let generation = 0;
		const restore = () => {
			picker.value = original;
			if (previous) container.style.setProperty(property,previous);
			else container.style.removeProperty(property);
		};
		const close = () => {
			generation++;
			if (area.hidden) return;
			area.hidden = true;
			toggle.textContent = '写真から色を選ぶ';
			restore();
		};
		const status = area.createEl('small',{attr:{role:'status'}});
		const choices = area.createDiv();
		choices.style.cssText = 'display:flex;gap:5px;margin:8px 0;flex-wrap:wrap';
		const actions = area.createDiv();
		actions.style.cssText = 'display:flex;gap:6px;justify-content:flex-end';
		const cancel = actions.createEl('button',{text:'取消'});
		cancel.onclick = close;
		const apply = actions.createEl('button',{text:'適用',cls:'mod-cta'});
		apply.onclick = async () => {
			if (this.getCurrentFile() !== file || area.hidden) return;
			apply.disabled = true;
			await this.plugin.setPageBackground(file,picker.value);
			apply.disabled = false;
		};
		const preview = color => {
			picker.value = color;
			container.style.setProperty(property,color);
			status.textContent = 'プレビュー '+color.toUpperCase();
			apply.disabled = false;
			for (const button of choices.children) {
				const selected = button.title === color;
				button.setAttribute('aria-pressed',String(selected));
				button.style.outline = selected ? '2px solid var(--text-normal)' : '';
			}
		};
		picker.addEventListener('change', () => {
			if (area.hidden) this.plugin.setPageBackground(file,picker.value);
			else preview(picker.value);
		});
		if (!sources.length) {
			toggle.disabled = true;
			toggle.title = '表示中の写真がありません';
			return close;
		}
		const select = area.createEl('select',{attr:{'aria-label':'色を抽出する写真'}});
		area.prepend(select);
		select.style.width = '100%';
		select.hidden = sources.length === 1;
		sources.forEach(([,label],i)=>select.createEl('option',{attr:{value:String(i)},text:label}));
		const load = async () => {
			const id = ++generation;
			const [image,label] = sources[Number(select.value)];
			choices.empty();
			apply.disabled = true;
			status.textContent = '色を抽出中…';
			try {
				const colors = await this.extractPhotoColors(image,container.ownerDocument);
				if (id !== generation || !panel.isConnected) return;
				if (!colors.length) throw Error('No opaque colors');
				status.textContent = label+'の写真から選択';
				for (const color of colors) {
					const chip = choices.createEl('button',{attr:{title:color,'aria-label':color,'aria-pressed':'false'}});
					chip.style.cssText = 'background:'+color+';width:32px;height:32px;min-width:0;padding:0;border:1px solid #8886;outline-offset:1px';
					chip.onclick = () => preview(color);
				}
			} catch {
				if (id === generation) status.textContent = '写真から色を取得できませんでした';
			}
		};
		select.onchange = () => { restore(); load(); };
		toggle.onclick = () => {
			if (!area.hidden) return close();
			area.hidden = false;
			toggle.textContent = '候補を閉じる';
			load();
		};
		return close;
	}

	cellPhoto( cell, file, path, editing, hasText, tile = -1 ) {
		const folder = (this.plugin.isSiteNote(file) ? this.plugin.sitePrefix() : '') + 'Attachments/';
		const image = typeof path === 'string' && path.startsWith(folder)
			&& /^mandala-[a-f0-9]{64}\.jpg$/.test(path.slice(folder.length))
			&& this.app.vault.getAbstractFileByPath(path);
		const src = (editing && this.photoDraft?.url) || ( editing && this.photoDraft?.removed ? '' :
			image instanceof TFile ? this.app.vault.getResourcePath( image ) : '' );
		cell.style.backgroundImage = '';
		if ( ! src ) return;
		const shade = editing ? 'linear-gradient(var(--background-primary) 0%,transparent 180%),' :
			hasText ? 'linear-gradient(var(--mandala-engine-photo-shade, #0009),var(--mandala-engine-photo-shade, #0009)),' : '';
		cell.style.backgroundImage = shade + 'url(' + JSON.stringify( src ) + ')';
		cell.style.backgroundSize = 'cover';
		cell.style.backgroundPosition = 'center';
		if (tile >= 0) {
			cell.style.backgroundSize = '300% 300%';
			cell.style.backgroundPosition = (tile % 3 * 50) + '% ' + Math.floor(tile / 3) * 50 + '%';
		}
		if ( hasText && ! editing ) {
			for ( const el of cell.querySelectorAll('h3,p,a,span') ) el.style.setProperty('color','#fff','important');
		}
	}

	registerCellPhotoDrop(cell, file, position) {
		const resolve = event => {
			if (this.draggedCell || !event.dataTransfer) return null;
			const drag = this.app.dragManager?.draggable;
			if (drag?.file instanceof TFile && drag.file.extension === 'md') return null;
			if (drag?.files?.length === 1 && /^(png|jpe?g|webp)$/i.test(drag.files[0].extension))
				return drag.files[0];
			return this.getDroppedImageFile(event, file.path);
		};
		const accept = event => {
			event.preventDefault();
			event.stopImmediatePropagation();
		};
		const clear = () => {
			cell.removeClass('is-drag-over');
			cell.style.removeProperty('outline');
		};
		cell.addEventListener('dragover', event => {
			if (!resolve(event)) return;
			accept(event);
			event.dataTransfer.dropEffect = 'copy';
			cell.style.outline = '2px solid var(--interactive-accent)';
		}, true);
		cell.addEventListener('dragleave', clear);
		cell.addEventListener('drop', async event => {
			const image = resolve(event);
			clear();
			if (!image) return;
			accept(event);
			const mime = {jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp'}[image.extension.toLowerCase()];
			if (!mime) return new Notice('JPEG・PNG・WebPを選んでください。');
			if (this.loadingPhoto || this.savingPhoto || (this.editingPosition !== null && this.editingPosition !== position))
				return new Notice('編集中のセルを保存またはキャンセルしてください。');
			const confirm = this.plugin.isSiteNote(file) && !this.plugin.isSiteNote(image);
			const session = this.editingInitial;
			const editing = this.editingPosition === position;
			this.loadingPhoto = true;
			try {
				const bytes = await this.app.vault.readBinary(image);
				const url = await this.prepareCellPhoto(new Blob([bytes], {type:mime}), file);
				if (this.getCurrentFile() !== file || session !== this.editingInitial || !cell.isConnected) return;
				if (editing || confirm) {
					if (!editing) await this.beginEditingFromCell(cell);
					if (this.editingPosition !== position || this.getCurrentFile() !== file) return;
					this.photoDraft = {url};
					this.refreshPhotoPreview?.();
					if (confirm) new Notice('保存すると公開用の写真を ' + this.plugin.sitePrefix() + 'Attachments に作成します。');
					return;
				}
				const target = this.photoTarget(file,position);
				const full = await this.choosePhotoScope(target,position);
				if (full === null || this.getCurrentFile() !== file || session !== this.editingInitial || !cell.isConnected) return;
				const path = await this.storePhoto(file,{url});
				await this.savePlacement(target,path,full);
				await this.plugin.refreshViews();
			} catch (error) {
				console.error(error);
				new Notice('写真を配置できませんでした。画像と保存先を確認してください。');
			} finally { this.loadingPhoto = false; }
		}, true);
	}

	async prepareCellPhoto(photo, file) {
		// An existing managed JPEG already has its final encoding. A second
		// canvas pass would change its digest and create another attachment.
		if (file && photo.type === 'image/jpeg' && photo.size <= 8 * 1024 * 1024) {
			const bytes = await photo.arrayBuffer();
			const hash = await this.cellPhotoHash(bytes);
			const path = this.cellPhotoFolder(file) + '/mandala-' + hash + '.jpg';
			const existing = this.app.vault.getAbstractFileByPath(path);
			if (existing instanceof TFile && existing.path === path) {
				if (await this.cellPhotoHash(await this.app.vault.readBinary(existing)) !== hash)
					throw Error('Attachment hash mismatch');
				return await new Promise((resolve, reject) => {
					const reader = new FileReader();
					reader.onload = () => resolve(reader.result);
					reader.onerror = reader.onabort = () => reject(Error('JPEG'));
					reader.readAsDataURL(photo);
				});
			}
		}
		const url = URL.createObjectURL(photo);
		try {
			if (!['image/jpeg','image/png','image/webp'].includes(photo.type)) throw Error();
			const img = new Image();
			img.src = url;
			await img.decode();
			const size = Math.min(img.naturalWidth,img.naturalHeight);
			const canvas = document.createElement('canvas');
			canvas.width = canvas.height = Math.min(900,size);
			const ctx = canvas.getContext('2d');
			ctx.fillStyle = '#fff';
			ctx.fillRect(0,0,canvas.width,canvas.height);
			ctx.drawImage(img,(img.naturalWidth-size)/2,(img.naturalHeight-size)/2,size,size,0,0,canvas.width,canvas.height);
			const preview = canvas.toDataURL('image/jpeg',0.86);
			if (!preview.startsWith('data:image/jpeg;base64,')) throw Error();
			return preview;
		} finally { URL.revokeObjectURL(url); }
	}

	cellAction(actions, icon, label, cls = '') {
		const button = actions.createEl('button', {
			cls: ('mandala-cell-action ' + cls).trim(),
			attr: { type: 'button', title: label, 'aria-label': label },
		});
		setIcon(button, icon);
		if (!button.querySelector('svg')) button.textContent = label;
		return button;
	}

	scopeBadge(nav, file) {
		if (!this.plugin.sitePrefix()) return;
		const site = this.plugin.isSiteNote(file);
		const label = site ? '公開用' : '個人用';
		const hint = site ? '公開用フォルダ内のノートです。公開済みかどうかは示しません。'
			: '公開用フォルダの外にあるノートです。サイトの公開対象外です。';
		const tag = nav.createEl('span', {
			cls: 'mandala-scope' + (site ? ' is-site' : ''),
			attr: {title: hint, 'aria-label': label + '。' + hint},
		});
		setIcon(tag.createEl('span'), site ? 'globe' : 'lock');
		tag.createEl('span', {text: label});
	}

	editHint(kind, title, summary, photo) {
		if (kind === 'reference') return '参照 · このセルだけ変更';
		if (kind === 'child') return '子ノート · ノートを変更';
		if (kind === 'root') return 'ルート · ノートを変更';
		if (kind === 'missing') return 'リンク先が見つかりません';
		if (title) return '新規 · 子ノートを作成';
		if (summary) return '新規 · タイトルが必要';
		return photo ? '写真 · ノートなし' : '空セル · 新規入力';
	}

	photoControls( actions, cell, file, position, path, kind ) {
		const badge = cell.createEl('span', {cls:'mandala-edit-kind', attr:{role:'status'}});
		const title = cell.querySelector('.mandala-engine-cell__note-editor');
		const summary = cell.querySelector('.mandala-engine-cell__summary-editor');
		const describe = () => {
			const photo = !this.photoDraft?.removed && (path || this.photoDraft?.url);
			const text = this.editHint(kind, title.innerText.trim(), summary.innerText.trim(), photo);
			if (badge.textContent !== text) badge.textContent = text;
		};
		cell.addEventListener('input', describe);
		const session = this.editingInitial;
		actions.style.opacity = '1';
		const pick = this.cellAction(actions, 'image', '背景画像を選択');
		const settings = this.cellAction(actions, 'sliders-horizontal', '背景画像の表示設定');
		settings.onclick = async () => {
			if (this.choosingScope) return;
			this.choosingScope = true;
			try {
				const target = this.photoTarget(file,position);
				const scope = await this.choosePhotoScope(target,position,this.photoDraft?.scope);
				if (scope && session === this.editingInitial) {
					this.photoDraft = {...this.photoDraft, scope, existing:path};
					update();
				}
			} finally { this.choosingScope = false; }
		};
		const remove = this.cellAction(actions, 'image-off', '背景画像を解除');
		actions.style.flexWrap = 'wrap';
		actions.style.maxWidth = '96%';
		const update = () => {
			describe();
			remove.hidden = this.photoDraft?.removed || !(path || this.photoDraft?.url);
			settings.hidden = remove.hidden || !!(position && !this.photoTarget(file,position).link);
			this.cellPhoto(cell, file, path, true, false);
		};
		this.refreshPhotoPreview = update;
		update();
		remove.onclick = () => { this.photoDraft = {removed:true}; update(); };
		pick.onclick = () => {
			const input = document.createElement('input');
			input.type = 'file';
			input.accept = 'image/jpeg,image/png,image/webp';
			input.onchange = async () => {
				const photo = input.files[0];
				if (!photo || session !== this.editingInitial) return;
				this.loadingPhoto = true;
				try {
					const preview = await this.prepareCellPhoto(photo, file);
					if (session !== this.editingInitial || this.editingPosition !== position) return;
					this.photoDraft = {url:preview};
					update();
				} catch { new Notice('写真を読み込めません。JPEG・PNG・WebPを選んでください。'); }
				finally { this.loadingPhoto = false; }
			};
			input.click();
		};
	}

	cellPhotoFolder(file) {
		return (this.plugin.isSiteNote(file) ? this.plugin.sitePrefix() : '') + 'Attachments';
	}

	async cellPhotoHash(data) {
		return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)), b=>b.toString(16).padStart(2,'0')).join('');
	}

	async storePhoto( file, draft ) {
		if (!draft) return undefined;
		if (draft.removed) return '';
		if (!draft.url && draft.scope) return draft.existing;
		const raw = Uint8Array.from(atob(draft.url.split(',')[1]), c=>c.charCodeAt(0));
		// Canvas JPEG encoders can include JFIF and ICC segments. Keep only image data.
		const parts = [raw.slice(0,2)];
		let i=2;
		while (i+4 < raw.length) {
			const marker = raw[i+1];
			if (marker===0xda) break;
			const end=i+2+raw[i+2]*256+raw[i+3];
			if (raw[i]!==255 || end<=i+2 || end>raw.length) throw Error('JPEG');
			if (![0xfe].includes(marker) && !(marker>=0xe0 && marker<=0xef)) parts.push(raw.slice(i,end));
			i=end;
		}
		parts.push(raw.slice(i));
		const data = new Uint8Array(await new Blob(parts).arrayBuffer());
		const hash = await this.cellPhotoHash(data);
		const folder = this.cellPhotoFolder(file);
		const vault = this.app.vault;
		if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder);
		const path = folder + '/mandala-' + hash + '.jpg';
		if (!vault.getAbstractFileByPath(path)) await vault.createBinary(path,data.buffer);
		return path;
	}

	hasUnsavedChanges() {
		if (this.photoDraft) return true;
		const values = this.getEditorValues();
		return Boolean(
			values
			&& this.editingInitial
			&& (
				values.title !== this.editingInitial.title
				|| values.summary !== this.editingInitial.summary
			)
		);
	}

	async saveCurrentEditing() {
		if (this.loadingPhoto) { new Notice('画像の読み込み中です。'); return false; }
		if ( this.mobileEditorAnimating ) {
			return false;
		}
		const position = this.editingPosition;
		const values = this.getEditorValues();
		const file = this.getCurrentFile();
		if ( position === null || ! values || ! ( file instanceof TFile ) ) {
			return false;
		}
		if (this.choosingScope) return false;
		const target = this.photoTarget(file,position);
		let full = this.photoDraft?.scope;
		if (!full && this.photoDraft?.url && !this.photoDraft.removed) {
			const draft = this.photoDraft;
			this.choosingScope = true;
			try { full = await this.choosePhotoScope(target,position,target,!!values.title); }
			finally { this.choosingScope = false; }
			if (full === null || draft !== this.photoDraft || this.getCurrentFile() !== file || this.editingPosition !== position) return false;
		}
		await this.animateMobileEditorExit();

		const cache = this.app.metadataCache.getFileCache( file );
		const frontmatter = cache && cache.frontmatter ? cache.frontmatter : {};
		const link = position === 0
			? ''
			: this.plugin.cleanLink( frontmatter[ `mandala_${ position }` ] || '' );
		const draft = this.photoDraft;
		const onlyPhoto = position !== 0 && !link && !values.title && !values.summary && (draft || frontmatter['mandala_'+position+'_image']);
		const photoChange = draft && (position === 0 || link) && values.title === this.editingInitial.title && values.summary === this.editingInitial.summary;
		if (this.savingPhoto) return false;
		this.savingPhoto = true;
		let saved = false;
		try {
			const photo = await this.storePhoto(file,draft);
			this.editingPosition = null;
			if (onlyPhoto || photoChange) {
				if (draft) await this.savePlacement(target,photo,full);
				await this.plugin.refreshViews();
				saved = true;
			} else {
				if (position === 0) {
					if (draft && target.slot && values.title.trim()) await this.savePlacement(target,photo,full);
					saved = await this.plugin.saveCenterCell(file,values.title,values.summary,target.slot ? undefined : photo,full?.full);
				} else {
					const titleEdited = values.title !== this.editingInitial.title;
					saved = await this.plugin.saveCell(file,position,link,values.title,values.summary,'',photo,full,titleEdited,values.summary !== this.editingInitial.summary);
				}
			}
		} catch (error) { console.error(error); new Notice('保存できませんでした。画像と保存先を確認してください。'); }
		finally { this.savingPhoto = false; }
		if (saved) this.photoDraft = null;
		if ( saved ) {
			this.editMode = false;
			this.editingInitial = null;
			this.mobileEditingOrigin = null;
			return true;
		}

		this.editingPosition = position;
		await this.render();
		return false;
	}

	async discardCurrentEditing() {
		this.photoDraft = null;
		if ( this.mobileEditorAnimating ) {
			return;
		}
		await this.animateMobileEditorExit();
		this.editMode = false;
		this.editingPosition = null;
		this.editingInitial = null;
		this.mobileEditingOrigin = null;
		await this.render();
	}

	async requestExitEditing() {
		if ( this.editingPosition === null ) {
			return;
		}
		if ( ! this.hasUnsavedChanges() ) {
			await this.discardCurrentEditing();
			return;
		}
		if ( this.unsavedModalOpen ) {
			return;
		}
		this.unsavedModalOpen = true;
		const modal = new UnsavedChangesModal(
			this.app,
			async () => {
				const saved = await this.saveCurrentEditing();
				if ( saved ) {
					this.unsavedModalOpen = false;
				}
				return saved;
			},
			async () => {
				this.unsavedModalOpen = false;
				await this.discardCurrentEditing();
			}
		);
		const originalClose = modal.onClose.bind( modal );
		modal.onClose = () => {
			this.unsavedModalOpen = false;
			originalClose();
		};
		modal.open();
	}

	getDroppedMarkdownFile( event, sourcePath ) {
		const draggable = this.app.dragManager && this.app.dragManager.draggable;
		if ( draggable && draggable.file instanceof TFile ) {
			return draggable.file.extension === 'md' ? draggable.file : null;
		}

		const transfer = event.dataTransfer;
		if ( ! transfer ) {
			return null;
		}

		const candidates = [];
		for ( const type of [ 'text/plain', 'text/uri-list', 'application/json' ] ) {
			const value = transfer.getData( type );
			if ( value ) {
				candidates.push( value );
			}
		}

		for ( const candidate of candidates ) {
			let value = candidate.trim();
			if ( value.startsWith( '{' ) ) {
				try {
					const parsed = JSON.parse( value );
					value = parsed.path || parsed.file || parsed.link || '';
				} catch ( error ) {
					continue;
				}
			}

			value = this.plugin.cleanLink( value ).replace( /\.md$/i, '' );
			const file = this.app.metadataCache.getFirstLinkpathDest( value, sourcePath );
			if ( file instanceof TFile && file.extension === 'md' ) {
				return file;
			}
		}

		return null;
	}

	getDroppedImageFile( event, sourcePath ) {
		const isImage = ( file ) => (
			file instanceof TFile
			&& [ 'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'svg' ]
				.includes( file.extension.toLowerCase() )
		);
		const draggable = this.app.dragManager && this.app.dragManager.draggable;
		if ( draggable && isImage( draggable.file ) ) {
			return draggable.file;
		}

		const transfer = event.dataTransfer;
		if ( ! transfer ) {
			return null;
		}
		const candidates = [];
		for ( const type of [ 'text/plain', 'text/uri-list', 'application/json' ] ) {
			const value = transfer.getData( type );
			if ( value ) {
				candidates.push( value );
			}
		}
		for ( const candidate of candidates ) {
			let value = candidate.trim();
			if ( value.startsWith( '{' ) ) {
				try {
					const parsed = JSON.parse( value );
					value = parsed.path || parsed.file || parsed.link || '';
				} catch ( error ) {
					continue;
				}
			}
			value = this.plugin.cleanLink( value );
			const exactFile = this.app.vault.getAbstractFileByPath( value );
			if ( isImage( exactFile ) ) {
				return exactFile;
			}
			const resolvedFile = this.app.metadataCache.getFirstLinkpathDest( value, sourcePath );
			if ( isImage( resolvedFile ) ) {
				return resolvedFile;
			}
		}
		return null;
	}

	registerBackgroundImageDrop( container, sourceFile ) {
		this.clearBackgroundImageDrop();
		const isBackgroundTarget = ( target ) => (
			target
			&& typeof target.closest === 'function'
			&& ! target.closest( '.mandala-engine-cell' )
			&& ! target.closest( '.mandala-engine-header' )
			&& ! target.closest( '.mandala-engine-track' )
		);
		const onDragOver = ( event ) => {
			if ( this.draggedCell || ! isBackgroundTarget( event.target ) ) {
				return;
			}
			event.preventDefault();
			container.addClass( 'is-background-image-drag-over' );
			if ( event.dataTransfer ) {
				event.dataTransfer.dropEffect = 'copy';
			}
		};
		const onDragLeave = ( event ) => {
			if ( event.relatedTarget && container.contains( event.relatedTarget ) ) {
				return;
			}
			container.removeClass( 'is-background-image-drag-over' );
		};
		const onDrop = async ( event ) => {
			container.removeClass( 'is-background-image-drag-over' );
			if ( this.draggedCell || ! isBackgroundTarget( event.target ) ) {
				return;
			}
			event.preventDefault();
			event.stopPropagation();
			const imageFile = this.getDroppedImageFile( event, sourceFile.path );
			if ( ! imageFile ) {
				new Notice( 'Vault内の画像ファイルを背景へドロップしてください。' );
				return;
			}
			await this.plugin.setMandalaBackgroundImage( sourceFile, imageFile );
		};
		container.addEventListener( 'dragover', onDragOver );
		container.addEventListener( 'dragleave', onDragLeave );
		container.addEventListener( 'drop', onDrop );
		this.backgroundImageDropBinding = {
			container,
			onDragOver,
			onDragLeave,
			onDrop,
		};
	}

	clearBackgroundImageDrop() {
		const binding = this.backgroundImageDropBinding;
		if ( ! binding ) {
			return;
		}
		binding.container.removeEventListener( 'dragover', binding.onDragOver );
		binding.container.removeEventListener( 'dragleave', binding.onDragLeave );
		binding.container.removeEventListener( 'drop', binding.onDrop );
		binding.container.removeClass( 'is-background-image-drag-over' );
		this.backgroundImageDropBinding = null;
	}

	clearContainerClickBinding() {
		const binding = this.containerClickBinding;
		if ( ! binding ) {
			return;
		}
		binding.container.removeEventListener( 'click', binding.onClick );
		this.containerClickBinding = null;
	}

	registerEmptyCellDrop( cell, sourceFile, position ) {
		cell.addEventListener( 'dragover', ( event ) => {
			if ( this.draggedCell ) {
				return;
			}
			this.dragLastActivity = Date.now();
			event.preventDefault();
			cell.addClass( 'is-drag-over' );
			if ( event.dataTransfer ) {
				event.dataTransfer.dropEffect = 'link';
			}
		} );
		cell.addEventListener( 'dragleave', () => cell.removeClass( 'is-drag-over' ) );
		cell.addEventListener( 'drop', async ( event ) => {
			if ( this.draggedCell ) {
				return;
			}
			event.preventDefault();
			event.stopPropagation();
			cell.removeClass( 'is-drag-over' );
			const droppedFile = this.getDroppedMarkdownFile( event, sourceFile.path );
			if ( ! droppedFile ) {
				new Notice( 'Markdownファイルをドロップしてください。' );
				return;
			}

			const droppedCache = this.app.metadataCache.getFileCache( droppedFile );
			const droppedFrontmatter = droppedCache && droppedCache.frontmatter
				? droppedCache.frontmatter
				: {};
			await this.plugin.saveCell(
				sourceFile,
				position,
				droppedFile.path.replace( /\.md$/i, '' ),
				this.plugin.getMandalaTitle( droppedFile ),
				droppedFrontmatter.mandala_summary || '',
				'reference'
			);
		} );
	}

	registerCellReorder( cell, sourceFile, position, linkedFile ) {
		cell.addEventListener( 'dragover', ( event ) => {
			if (
				! this.draggedCell
				|| (
					this.draggedCell.sourcePath === sourceFile.path
					&& this.draggedCell.position === position
				)
			) {
				return;
			}
			const shareRequested = Boolean( this.draggedCell.shareMode || event.altKey );
			if ( ! shareRequested && this.isForbiddenDragTarget( sourceFile ) ) {
				cell.removeClass( 'is-reorder-target' );
				const targetKey = `${ sourceFile.path }::${ position }`;
				if ( this.dragEnterTargetKey === targetKey ) {
					this.clearDragEnterTimer();
				}
				if ( event.dataTransfer ) {
					event.dataTransfer.dropEffect = 'none';
				}
				return;
			}
			this.dragLastActivity = Date.now();
			event.preventDefault();
			cell.addClass( 'is-reorder-target' );
			if ( linkedFile instanceof TFile ) {
				this.scheduleDragNavigation( cell, linkedFile, sourceFile, position );
			} else {
				this.clearDragEnterTimer();
			}
			if ( event.dataTransfer ) {
				event.dataTransfer.dropEffect = shareRequested ? 'copy' : 'move';
			}
		} );
		cell.addEventListener( 'dragleave', () => {
			cell.removeClass( 'is-reorder-target' );
			const targetKey = `${ sourceFile.path }::${ position }`;
			if ( this.dragEnterTargetKey === targetKey ) {
				this.clearDragEnterTimer();
			}
		} );
		cell.addEventListener( 'drop', async ( event ) => {
			if (
				! this.draggedCell
				|| (
					this.draggedCell.sourcePath === sourceFile.path
					&& this.draggedCell.position === position
				)
			) {
				return;
			}
			event.preventDefault();
			event.stopPropagation();
			const dragPayload = { ...this.draggedCell };
			const shareRequested = Boolean( dragPayload.shareMode || event.altKey );
			this.clearDragEnterTimer();
			this.suppressCellClick = true;
			try {
				const originalSourceFile = this.app.vault.getAbstractFileByPath(
					dragPayload.sourcePath
				);
				if ( ! ( originalSourceFile instanceof TFile ) ) {
					new Notice( '移動元のMandalaが見つかりません。' );
					return;
				}
				if ( shareRequested ) {
					if ( linkedFile instanceof TFile ) {
						new Notice( '共有先には空のセルを選んでください。' );
						return;
					}
					await this.plugin.shareCell(
						originalSourceFile,
						dragPayload.position,
						sourceFile,
						position
					);
					return;
				}
				const draggedLinkedFile = dragPayload.linkedPath
					? this.app.vault.getAbstractFileByPath( dragPayload.linkedPath )
					: null;
				if (
					sourceFile.path !== originalSourceFile.path
					&& draggedLinkedFile instanceof TFile
					&& this.plugin.isFileWithinMandalaBranch( sourceFile, draggedLinkedFile )
				) {
					new Notice( '自分自身または自分の下位階層には移動できません。' );
					return;
				}
				if ( originalSourceFile.path === sourceFile.path ) {
					await this.plugin.swapCells(
						sourceFile,
						dragPayload.position,
						position,
						Boolean( linkedFile )
					);
				} else {
					await this.plugin.transferCellAcrossMandalas(
						originalSourceFile,
						dragPayload.position,
						sourceFile,
						position
					);
				}
			} finally {
				this.clearCellDrag();
			}
		} );

		if (!linkedFile && !this.plugin.getCellSnapshot(sourceFile,position).image) return;
		cell.setAttr( 'draggable', 'true' );
		cell.addEventListener( 'dragstart', ( event ) => {
			this.draggedCell = {
				sourcePath: sourceFile.path,
				position,
				linkedPath: linkedFile?.path || '',
				shareMode: event.altKey,
			};
			this.dragLastActivity = Date.now();
			this.suppressCellClick = true;
			cell.addClass( 'is-reorder-source' );
			if ( event.dataTransfer ) {
				this.setRoundedCellDragImage( event, cell );
				event.dataTransfer.effectAllowed = 'copyMove';
				event.dataTransfer.setData(
					'application/x-mandala-cell',
					JSON.stringify( this.draggedCell )
				);
			}
		} );
		cell.addEventListener( 'dragend', () => {
			if (
				this.dragNavigationInProgress
				|| ( this.draggedCell && this.draggedCell.crossPage )
			) {
				this.deferCrossPageDragCleanup();
				return;
			}
			this.clearCellDrag();
		} );
	}

	async onOpen() {
		// Capture before document-level shortcuts, only in this view's active cell editor.
		this.registerDomEvent(this.containerEl.ownerDocument.defaultView, 'keydown', event => {
			if (!event.altKey || this.editingPosition === null) return;
			const field = event.target?.closest?.('.mandala-engine-cell__note-editor, .mandala-engine-cell__summary-editor');
			if (!field || !this.containerEl.contains(field)) return;
			const cell = field.closest('.mandala-engine-cell.is-editing');
			if (cell?.dataset.position !== String(this.editingPosition)) return;
			this.handleOptionReturn(event);
		}, {capture: true});
		this.registerDomEvent( this.containerEl.ownerDocument, 'keydown', async ( event ) => {
			if ( event.isComposing || event.keyCode === 229 ) {
				return;
			}
			if (event.target?.closest?.('.modal-container')) return;
			if ( event.key === 'Escape' && this.draggedCell ) {
				event.preventDefault();
				this.clearCellDrag();
				return;
			}
			if ( this.editingPosition !== null ) {
				if ( event.key === 'Escape' ) {
					event.preventDefault();
					await this.requestExitEditing();
				} else if ( event.key === 'Enter' && ( event.metaKey || event.ctrlKey ) ) {
					event.preventDefault();
					await this.saveCurrentEditing();
				}
				return;
			}
			const target = event.target;
			if (
				target
				&& (
					target.isContentEditable
					|| [ 'INPUT', 'TEXTAREA', 'SELECT' ].includes( target.tagName )
				)
			) {
				return;
			}
			if ( event.key.toLowerCase() === 'z' && ( event.metaKey || event.ctrlKey ) ) {
				event.preventDefault();
				await this.plugin.undoLastCellOperation();
				return;
			}
			if ( event.key.toLowerCase() !== 'e' || this.hoveredPosition === null ) {
				return;
			}
			const cell = this.containerEl.querySelector(
				`.mandala-engine-cell[data-position="${ this.hoveredPosition }"]`
			);
			if ( cell && cell.dataset.canEdit === 'true' ) {
				event.preventDefault();
				await this.beginEditingFromCell( cell );
			}
		} );
		this.registerDomEvent( this.containerEl.ownerDocument, 'dragend', () => {
			if ( ! this.draggedCell ) {
				return;
			}
			if ( this.dragNavigationInProgress || this.draggedCell.crossPage ) {
				this.deferCrossPageDragCleanup();
				return;
			}
			this.clearCellDrag();
		} );
		this.watchFolderNotes();
		this.registerEvent(
			this.app.workspace.on( 'file-open', () => {
				if ( this.mode === 'sidebar' ) {
					this.render();
				}
			} )
		);
		this.registerEvent(
			this.app.metadataCache.on( 'changed', ( changedFile ) => {
				if (
					this.displayMode === 'outline'
					||
					changedFile === this.getCurrentFile()
					|| this.isFileLinkedFromCurrentMandala( changedFile )
				) {
					this.render();
				}
			} )
		);
		await this.render();
	}

	async onClose() {
		this.clearCellDrag();
		this.clearMobileTouchGesture();
		this.clearBackgroundImageDrop();
		this.clearContainerClickBinding();
	}

	async render() {
		const container = this.containerEl.children[ 1 ];
		this.clearMobileTouchGesture();
		this.clearBackgroundImageDrop();
		this.folderList = null;
		this.clearContainerClickBinding();
		container.empty();
		container.removeClass( 'mandala-engine-view--main' );
		container.removeClass( 'mandala-engine-view--sidebar' );
		container.removeClass( 'mandala-engine-view--odd-gray' );
		container.removeClass( 'mandala-engine-view--even-gray' );
		container.removeClass( 'mandala-engine-view--theme-auto' );
		container.removeClass( 'mandala-engine-view--theme-light' );
		container.removeClass( 'mandala-engine-view--theme-dark' );
		container.removeClass( 'mandala-engine-view--colors-obsidian' );
		container.removeClass( 'is-mobile-editing' );
		container.removeClass( 'is-mobile-grid-zoomed' );
		container.removeClass( 'is-outline-view' );
		container.addClass( 'mandala-engine-view' );
		container.addClass( `mandala-engine-view--${ this.mode }` );
		if ( this.editingPosition !== null ) {
			container.addClass( 'is-mobile-editing' );
		}
		const file = this.getCurrentFile();
		if (
			this.mode === 'main'
			&& file instanceof TFile
			&& this.app.workspace.activeLeaf === this.leaf
		) {
			const trackRoot = this.track.length
				? this.app.vault.getAbstractFileByPath( this.track[ 0 ] )
				: null;
			this.plugin.setExplorerContext( file, trackRoot, this.leaf );
		}
		if (
			this.mode === 'main'
			&& file instanceof TFile
			&& ! this.explicitOpenPending
			&& ! this.plugin.hasValidMandalaTrackRoot( this.track )
		) {
			await this.plugin.restoreLeafAsMarkdown( this.leaf, file );
			return;
		}
		if ( this.leaf && typeof this.leaf.updateHeader === 'function' ) {
			this.leaf.updateHeader();
		}
		const effectiveColorMode = file
			? this.plugin.getEffectiveCellColorMode( file )
			: this.plugin.settings.cellColorMode;
		const mandalaThemeMode = file
			? this.plugin.getMandalaThemeMode( file )
			: 'inherit';
		const effectiveThemeMode = file
			? this.plugin.getEffectiveMandalaThemeMode( file )
			: this.plugin.settings.themeMode;
		const resolvedTheme = this.plugin.resolveMandalaTheme( effectiveThemeMode );
		container.addClass( `mandala-engine-view--theme-${ effectiveThemeMode }` );
		if ( this.plugin.settings.colorSource === 'obsidian' ) {
			container.addClass( 'mandala-engine-view--colors-obsidian' );
		}
		const mandalaColors = file
			? this.plugin.getMandalaColors( file, resolvedTheme )
			: {
				...this.plugin.getStandardColors( resolvedTheme ),
				hasCustomBackground: false,
				hasCustomGrayCell: false,
			};
		const usesMandalaStandard = this.plugin.settings.colorSource === 'mandala';
		if ( mandalaColors.hasCustomBackground || usesMandalaStandard ) {
			container.style.setProperty( '--mandala-background-color', mandalaColors.background );
		} else {
			container.style.removeProperty( '--mandala-background-color' );
		}
		if ( usesMandalaStandard ) {
			container.style.setProperty( '--mandala-cell-color', mandalaColors.cell );
		} else {
			container.style.removeProperty( '--mandala-cell-color' );
		}
		if ( mandalaColors.hasCustomGrayCell || usesMandalaStandard ) {
			container.style.setProperty( '--mandala-gray-cell-color', mandalaColors.grayCell );
		} else {
			container.style.removeProperty( '--mandala-gray-cell-color' );
		}
		const backgroundImage = file
			? this.plugin.getMandalaBackgroundImage( file )
			: { file: null, opacity: 0.3 };
		if ( backgroundImage.file instanceof TFile ) {
			const resourcePath = this.app.vault.adapter.getResourcePath(
				backgroundImage.file.path
			);
			container.addClass( 'has-background-image' );
			container.style.setProperty(
				'--mandala-background-image',
				`url("${ resourcePath.replace( /"/g, '%22' ) }")`
			);
			container.style.setProperty(
				'--mandala-background-image-opacity',
				String( backgroundImage.opacity )
			);
		} else {
			container.removeClass( 'has-background-image' );
			container.style.removeProperty( '--mandala-background-image' );
			container.style.removeProperty( '--mandala-background-image-opacity' );
		}
		if ( effectiveColorMode === 'odd-gray' ) {
			container.addClass( 'mandala-engine-view--odd-gray' );
		} else if ( effectiveColorMode === 'even-gray' ) {
			container.addClass( 'mandala-engine-view--even-gray' );
		}

		const header = container.createDiv( 'mandala-engine-header' );
		header.createEl( 'strong', {
			text: file ? this.plugin.getMandalaTitle( file ) : 'Mandala Engine',
		} );
		if ( this.mode === 'main' ) {
			const displaySwitch = header.createDiv(
				`mandala-engine-display-switch is-${ this.displayMode }-active`
			);
			for ( const [ value, label, ariaLabel ] of [
				[ 'mandala', 'M', 'Mandala表示' ],
				[ 'outline', 'O', 'アウトライン表示' ],
			] ) {
				const button = displaySwitch.createEl( 'button', {
					text: label,
					cls: `mandala-engine-display-switch__button${ this.displayMode === value ? ' is-active' : '' }`,
					attr: {
						type: 'button',
						'aria-label': ariaLabel,
						'aria-pressed': this.displayMode === value ? 'true' : 'false',
					},
				} );
				button.disabled = this.editingPosition !== null;
				button.addEventListener( 'click', async ( event ) => {
					event.preventDefault();
					event.stopPropagation();
					if ( this.displayMode === value || this.editingPosition !== null ) {
						return;
					}
					this.displayMode = value;
					if ( value === 'outline' ) {
						for ( const path of this.track ) {
							this.outlineExpandedPaths.add( path );
						}
					}
					this.paletteOpen = false;
					this.clearCellDrag();
					this.clearMobileTouchGesture();
					await this.render();
					this.app.workspace.requestSaveLayout();
				} );
			}
		}
		const palette = header.createDiv( {
			cls: `mandala-engine-palette${ this.paletteOpen ? ' is-open' : '' }${ this.mode === 'main' && this.displayMode === 'outline' ? ' is-outline-hidden' : '' }`,
		} );
		let closePreview;
		const paletteToggle = palette.createEl( 'button', {
			cls: 'mandala-engine-palette__toggle clickable-icon',
			attr: {
				'aria-label': 'マンダラの設定',
				'aria-expanded': this.paletteOpen ? 'true' : 'false',
			},
		} );
		setIcon( paletteToggle, 'sliders-horizontal' );
		paletteToggle.addEventListener( 'click', () => {
			this.paletteOpen = ! this.paletteOpen;
			paletteToggle.setAttr( 'aria-expanded', this.paletteOpen ? 'true' : 'false' );
			if ( this.paletteOpen ) {
				palette.addClass( 'is-open' );
			} else {
				closePreview?.();
				palette.removeClass( 'is-open' );
			}
		} );

		const palettePanel = palette.createDiv( 'mandala-engine-palette__panel' );
		const onContainerClick = async ( event ) => {
			if ( ! this.editMode && ! this.paletteOpen ) {
				return;
			}

			const target = event.target;
			if ( ! target || typeof target.closest !== 'function' ) {
				return;
			}
			if ( target.closest( '.mandala-engine-header' ) ) {
				return;
			}
			if (
				target.closest( '.mandala-engine-cell' )
				|| target.closest( '.mandala-engine-track' )
			) {
				this.paletteOpen = false;
				closePreview?.();
				palette.removeClass( 'is-open' );
				paletteToggle.setAttr( 'aria-expanded', 'false' );
				return;
			}

			this.paletteOpen = false;
			if ( this.editingPosition !== null ) {
				await this.requestExitEditing();
			} else {
				await this.render();
			}
		};
		container.addEventListener( 'click', onContainerClick );
		this.containerClickBinding = {
			container,
			onClick: onContainerClick,
		};

		if ( ! file || file.extension !== 'md' ) {
			container.createEl( 'p', {
				text: 'Open a Markdown note to begin.',
			} );
			return;
		}
		if ( this.mode === 'main' && this.displayMode === 'mandala' ) {
			this.registerBackgroundImageDrop( container, file );
		}

		const sections = paletteSections(palettePanel, this, file, () => closePreview?.());
		const themeControl = sections.appearance.createDiv( 'mandala-engine-palette__color' );
		themeControl.createEl( 'label', { text: '外観' } );
		const themeSelect = themeControl.createEl( 'select' );
		for ( const [ value, label ] of [
			[ 'inherit', 'デフォルトから継承' ],
			[ 'auto', '自動' ],
			[ 'light', 'ライト' ],
			[ 'dark', 'ダーク' ],
		] ) {
			themeSelect.createEl( 'option', { text: label, value } );
		}
		themeSelect.value = mandalaThemeMode;
		themeSelect.addEventListener( 'change', async () => {
			await this.plugin.setMandalaRootTheme( file, themeSelect.value );
		} );
		themeControl.createEl( 'small', {
			text: `表示: ${ this.plugin.getThemeModeLabel( effectiveThemeMode, resolvedTheme ) }`,
		} );

		const colorControl = sections.appearance.createDiv( 'mandala-engine-palette__color' );
		colorControl.createEl( 'label', {
			text: 'セルの配色',
		} );
		const colorSelect = colorControl.createEl( 'select' );
		for ( const [ value, label ] of [
			[ 'inherit', '親から継承' ],
			[ 'all-white', 'すべて白' ],
			[ 'odd-gray', '1・3・5・7' ],
			[ 'even-gray', '2・4・6・8' ],
		] ) {
			colorSelect.createEl( 'option', { text: label, value } );
		}
		colorSelect.value = this.plugin.getMandalaColorMode( file );
		colorSelect.addEventListener( 'change', async () => {
			await this.plugin.setMandalaColorMode( file, colorSelect.value );
		} );
		colorControl.createEl( 'small', {
			text: `表示: ${ this.plugin.getColorModeLabel( effectiveColorMode ) }`,
		} );

		const rootFile = this.plugin.getMandalaRootFile( file );
		if (rootFile === file && this.plugin.getMandalaRole(file) === 'root') {
			const row = sections.folder.createDiv('mandala-engine-palette__color');
			const button = row.createEl('button', { text: '子ノートの保存先', type: 'button' });
			button.addEventListener('click', () => new ChildFolderModal(this.plugin, file).open());
			if (this.plugin.isSiteNote(file)) {
				const group = sections.publish.createDiv('mandala-engine-palette__color');
				const publish = group.createEl('button', { type:'button', text:'マンダラ全体の公開設定' });
				publish.onclick = () => new PublishTreeModal(this.plugin, file).open();
			}
			const value = this.plugin.folderSetting(file);
			row.createEl('small', { text: value === undefined ? '標準（Mandala）' :
				value === '.' ? 'このノートと同じフォルダ' : String(value) });
		}
		if ( this.plugin.isMandalaStructureFile( file ) ) {
			const pageColors = sections.background.createDiv( 'mandala-engine-palette__custom-colors' );
			const row = pageColors.createDiv( 'mandala-engine-palette__color-row' );
			row.createEl( 'span', { text: 'このページの背景' } );
			const picker = row.createEl( 'input', {
				attr: { type: 'color', 'aria-label': 'このページの背景色' },
			} );
			picker.value = mandalaColors.background;
			closePreview = this.addPhotoPalette( pageColors, container, file, backgroundImage.file, picker );
			pageColors.createEl( 'small', {
				text: mandalaColors.pageBackground ? 'このページ専用' : 'ルートから継承中',
			} );
			if ( mandalaColors.pageBackground ) {
				const reset = pageColors.createEl( 'button', {
					text: 'ルートの色に戻す',
					cls: 'mandala-engine-palette__reset-colors',
				} );
				reset.addEventListener( 'click', () => this.plugin.setPageBackground( file, null ) );
			}
		}
		const customColors = sections.background.createDiv( 'mandala-engine-palette__custom-colors' );
		customColors.createEl( 'label', {
			text: 'ルート共通の色',
			cls: 'mandala-engine-palette__section-label',
		} );
		const backgroundRow = customColors.createDiv( 'mandala-engine-palette__color-row' );
		backgroundRow.createEl( 'span', { text: '背景' } );
		const backgroundPicker = backgroundRow.createEl( 'input', {
			attr: {
				type: 'color',
				'aria-label': 'マンダラの背景色',
			},
		} );
		backgroundPicker.value = mandalaColors.rootBackground;
		backgroundPicker.addEventListener( 'change', async () => {
			await this.plugin.setMandalaRootColor(
				file,
				'mandala_background_color',
				backgroundPicker.value
			);
		} );

		const grayCellRow = customColors.createDiv( 'mandala-engine-palette__color-row' );
		grayCellRow.createEl( 'span', { text: 'グレーセル' } );
		const grayCellPicker = grayCellRow.createEl( 'input', {
			attr: {
				type: 'color',
				'aria-label': 'グレーセルの背景色',
			},
		} );
		grayCellPicker.value = mandalaColors.grayCell;
		grayCellPicker.addEventListener( 'change', async () => {
			await this.plugin.setMandalaRootColor(
				file,
				'mandala_gray_cell_color',
				grayCellPicker.value
			);
		} );

		const resetColors = customColors.createEl( 'button', {
			text: '共通の色を標準に戻す',
			cls: 'mandala-engine-palette__reset-colors',
		} );
		resetColors.addEventListener( 'click', async () => {
			await this.plugin.resetMandalaRootColors( file );
		} );
		customColors.createEl( 'small', {
			text: `保存先: ${ this.plugin.getMandalaTitle( rootFile ) }`,
		} );

		const backgroundImageControl = sections.background.createDiv(
			'mandala-engine-palette__background-image'
		);
		backgroundImageControl.createEl( 'label', {
			text: '背景画像',
			cls: 'mandala-engine-palette__section-label',
		} );
		const backgroundImageName = backgroundImageControl.createEl( 'small', {
			text: backgroundImage.file
				? backgroundImage.file.path
				: '背景へ画像をドロップ',
		} );
		const opacityRow = backgroundImageControl.createDiv(
			'mandala-engine-palette__opacity-row'
		);
		opacityRow.createEl( 'span', { text: '濃さ' } );
		const opacityValue = opacityRow.createEl( 'small', {
			text: `${ Math.round( backgroundImage.opacity * 100 ) }%`,
		} );
		const opacitySlider = backgroundImageControl.createEl( 'input', {
			attr: {
				type: 'range',
				min: '10',
				max: '100',
				step: '1',
				value: String( Math.round( backgroundImage.opacity * 100 ) ),
				'aria-label': '背景画像の濃さ',
			},
		} );
		opacitySlider.disabled = ! backgroundImage.file;
		opacitySlider.addEventListener( 'input', () => {
			const opacity = Number( opacitySlider.value ) / 100;
			opacityValue.setText( `${ opacitySlider.value }%` );
			container.style.setProperty(
				'--mandala-background-image-opacity',
				String( opacity )
			);
		} );
		opacitySlider.addEventListener( 'change', async () => {
			await this.plugin.setMandalaBackgroundImageOpacity(
				file,
				Number( opacitySlider.value ) / 100
			);
		} );
		const removeBackgroundImage = backgroundImageControl.createEl( 'button', {
			text: '背景画像を解除',
			cls: 'mandala-engine-palette__remove-background-image',
		} );
		removeBackgroundImage.disabled = ! backgroundImage.file;
		removeBackgroundImage.addEventListener( 'click', async () => {
			await this.plugin.clearMandalaBackgroundImage( file );
		} );

		if (file.name === 'index.md') {
			const lists = sections.folder.createDiv('mandala-option-lists');
			lists.createEl('strong', {text:'一覧を表示'});
			if (this.plugin.isSiteNote(file) && file.path !== this.plugin.sitePrefix() + 'index.md') {
				this.plugin.addFolderListOption(lists, file);
			}
			this.plugin.addFolderListOption(lists, file, true);
		}
		for (const body of Object.values(sections)) {
			if (!body.childElementCount) body.parentElement.remove();
		}

		const aboutButton = palettePanel.createEl( 'button', {
			text: `Mandala Engine v${ this.plugin.manifest.version }`,
			cls: 'mandala-engine-palette__about',
			attr: {
				type: 'button',
				'aria-label': 'About Mandala Engine',
			},
		} );
		aboutButton.addEventListener( 'click', ( event ) => {
			event.preventDefault();
			event.stopPropagation();
			new AboutMandalaEngineModal( this.app, this.plugin ).open();
		} );

		const cache = this.app.metadataCache.getFileCache( file );
		const frontmatter = cache && cache.frontmatter ? cache.frontmatter : {};
		if ( this.mode === 'main' && this.displayMode === 'mandala' ) {
			const portraitNotice = container.createDiv( 'mandala-engine-portrait-notice' );
			portraitNotice.createEl( 'strong', { text: '縦向きでお使いください' } );
			portraitNotice.createEl( 'span', { text: 'iPhoneを縦向きにするとマンダラを表示します。' } );
		}
		const workspace = this.mode === 'main'
			? container.createDiv( 'mandala-engine-workspace' )
			: container;
		if ( this.mode === 'main' && this.displayMode === 'outline' ) {
			container.addClass( 'is-outline-view' );
			await this.renderOutline( workspace, file );
			return;
		}

		if ( this.mode === 'main' ) {
			const validTrack = this.track.filter( ( path ) => {
				const trackFile = this.app.vault.getAbstractFileByPath( path );
				return trackFile instanceof TFile && trackFile.extension === 'md';
			} );
			this.track = validTrack.length ? validTrack : [ file.path ];

			const trackNav = workspace.createEl( 'nav', {
				cls: 'mandala-engine-track',
			} );
			const trackList = trackNav.createEl( 'ol', {
				cls: 'mandala-engine-track__list',
			} );
			const completeTrack = this.track.map( ( path, index ) => ( { path, index } ) );
			const visibleTrack = completeTrack.length > 4
				? [
					completeTrack[ 0 ],
					{ isEllipsis: true },
					...completeTrack.slice( -2 ),
				]
				: completeTrack;
			for ( const entry of visibleTrack ) {
				if ( entry.isEllipsis ) {
					const ellipsisItem = trackList.createEl( 'li', {
						cls: 'mandala-engine-track__item mandala-engine-track__ellipsis',
					} );
					ellipsisItem.createEl( 'span', { text: '…' } );
					continue;
				}

				const { path, index } = entry;
				const trackFile = this.app.vault.getAbstractFileByPath( path );
				if ( ! ( trackFile instanceof TFile ) ) {
					continue;
				}
				const item = trackList.createEl( 'li', {
					cls: 'mandala-engine-track__item',
				} );
				if ( index === 0 ) {
					const rootSwitcher = item.createSpan( {
						cls: 'mandala-engine-track__root-switcher',
					} );
					const rootButton = rootSwitcher.createEl( 'button', {
						text: this.plugin.getMandalaTitle( trackFile ),
						cls: 'mandala-engine-track__button mandala-engine-track__root-home',
						attr: {
							type: 'button',
							'aria-label': `${ this.plugin.getMandalaTitle( trackFile ) }のルートへ戻る`,
							...( index === this.track.length - 1
								? { 'aria-current': 'page' }
								: {} ),
						},
					} );
					rootButton.addEventListener( 'click', () => this.navigateTo( trackFile ) );
					const rootMenuButton = rootSwitcher.createEl( 'button', {
						cls: 'mandala-engine-track__root-menu',
						attr: {
							type: 'button',
							'aria-label': '別のMandalaへ移動',
							'aria-haspopup': 'menu',
						},
					} );
					const rootChevron = rootMenuButton.createSpan( {
						cls: 'mandala-engine-track__root-chevron',
					} );
					setIcon( rootChevron, 'chevron-down' );
					rootMenuButton.addEventListener( 'click', ( event ) => {
						this.showMandalaRootMenu( event, trackFile );
					} );
				} else if ( index === this.track.length - 1 ) {
					item.createEl( 'span', {
						text: this.plugin.getMandalaTitle( trackFile ),
						cls: 'mandala-engine-track__current',
						attr: { 'aria-current': 'page' },
					} );
				} else {
					const trackButton = item.createEl( 'button', {
						text: this.plugin.getMandalaTitle( trackFile ),
						cls: 'mandala-engine-track__button',
					} );
					trackButton.addEventListener( 'click', () => this.navigateTo( trackFile ) );
				}
			}
			this.scopeBadge(trackNav, file);
		}

		const grid = workspace.createDiv( 'mandala-engine-grid' );
		if (file.name === 'index.md' && frontmatter.mandala_show_obsidian_list === true && this.editingPosition === null) {
			const el = workspace.createEl('section', {cls:'mandala-folder-notes'});
			this.folderList = {el, index:file};
			this.renderFolderNotes();
		}
		const placement = this.photoTarget(file,0);
		const mosaic = placement.full && placement.path;

		for ( const position of CELL_ORDER ) {
			const cell = grid.createDiv( {
				cls: `mandala-engine-cell${ position === 0 ? ' mandala-engine-cell--center' : '' }`,
			} );
			cell.dataset.position = String( position );
			if (
				this.draggedCell
				&& (
					(
						this.draggedCell.sourcePath === file.path
						&& this.draggedCell.position === position
					)
					|| (
						position === 0
						&& this.draggedCell.fromCenter
						&& this.draggedCell.linkedPath === file.path
					)
				)
			) {
				cell.addClass( 'is-reorder-source' );
			}
			cell.addEventListener( 'mouseenter', () => {
				this.hoveredPosition = position;
			} );
			cell.addEventListener( 'mouseleave', () => {
				if ( this.hoveredPosition === position ) {
					this.hoveredPosition = null;
				}
			} );

			if ( position === 0 ) {
				const summary = frontmatter.mandala_summary || '';
				this.registerCellPhotoDrop(cell, file, 0);
				const isRootCell = this.mode === 'main' && this.track.length === 1;
				const previousPath = this.mode === 'main' && this.track.length > 1
					? this.track[ this.track.length - 2 ]
					: '';
				const previousFile = previousPath
					? this.app.vault.getAbstractFileByPath( previousPath )
					: null;
				const parentPosition = placement.slot || (previousFile instanceof TFile
					? this.plugin.findCellPositionLinkingTo( previousFile, file )
					: -1);

				if ( this.editingPosition === 0 ) {
					cell.addClass( 'is-editing' );
					const titleEditor = cell.createEl( 'h3', {
						text: this.plugin.getMandalaTitle( file ),
						cls: 'mandala-engine-cell__note-editor',
						attr: {
							contenteditable: 'true',
							'data-placeholder': 'タイトル',
							spellcheck: 'false',
						},
					} );
					const summaryEditor = cell.createEl( 'p', {
						text: String( summary ),
						cls: 'mandala-engine-cell__summary-editor',
						attr: {
							contenteditable: 'true',
							'data-placeholder': '要約文',
						},
					} );

					this.bindCellEditorKeys(titleEditor, summaryEditor);

					const actions = cell.createDiv( 'mandala-engine-cell__actions' );
					this.photoControls(actions, cell, file, 0, placement.path, this.plugin.getMandalaRole(file));
					const save = this.cellAction(actions, 'check', '保存', 'mod-cta');
					save.addEventListener( 'click', () => this.saveCurrentEditing() );

					if ( previousFile instanceof TFile && parentPosition > 0 ) {
						const previousCache = this.app.metadataCache.getFileCache( previousFile );
						const previousFrontmatter = previousCache && previousCache.frontmatter
							? previousCache.frontmatter
							: {};
						const connectionType = this.plugin.getCellConnectionType(
							previousFrontmatter,
							parentPosition,
							file
						);
						const isSharedCell = connectionType !== 'reference' && this.plugin.isSharedMandalaFile( file );
						const remove = this.cellAction(actions, 'trash-2', 'セルを削除');
						remove.addEventListener( 'click', () => {
							const finishAndReturn = async () => {
								this.editingPosition = null;
								this.editMode = false;
								this.editingInitial = null;
								this.mobileEditingOrigin = null;
								await this.navigateTo( previousFile );
							};
							if ( isSharedCell ) {
								new DeleteSharedFileModal(
									this.app,
									this.plugin,
									file,
									async () => {
										await this.plugin.clearSharedCell(
											previousFile,
											parentPosition,
											file,
											connectionType
										);
										await finishAndReturn();
									},
									finishAndReturn
								).open();
								return;
							}
							new DeleteLinkedFileModal(
								this.app,
								this.plugin,
								file,
								connectionType,
								async () => {
									this.editingPosition = null;
									this.editMode = false;
									this.editingInitial = null;
									this.mobileEditingOrigin = null;
									await this.plugin.clearCell( previousFile, parentPosition );
									await this.navigateTo( previousFile );
								}
							).open();
						} );
					}

					const cancel = this.cellAction(actions, 'x', 'キャンセル');
					cancel.addEventListener( 'click', () => this.requestExitEditing() );
					continue;
				}

				cellHeading(cell, this.plugin.getMandalaTitle( file ));
				if ( summary ) {
					cell.createEl( 'p', {
						text: String( summary ),
						cls: this.isShortCellSummary( summary )
							? 'mandala-engine-cell__summary--short'
							: '',
					} );
				}
				if ( await this.hasMarkdownBody( file ) ) {
					cell.addClass( 'is-reference-document' );
					this.createMarkdownOpenButton( cell, file );
				}

				const parent = this.plugin.getMandalaParentLink( frontmatter, file );
				const image = placement.path;
				if (image) this.cellPhoto(cell, file, image, false, true, mosaic ? 4 : -1);
				if ( isRootCell ) {
					cell.addClass( 'is-editable' );
					cell.dataset.canEdit = 'true';
					cell.dataset.editTitle = this.plugin.getMandalaTitle( file );
					cell.dataset.editSummary = String( summary );
					cell.setAttr( 'tabindex', '0' );
					cell.addEventListener( 'click', async ( event ) => {
						if ( this.isMobileCellClickSuppressed( file.path, 0 ) ) {
							return;
						}
						if ( await this.handleMobileTouchTarget( file, 0, file ) ) {
							return;
						}
						if ( event.altKey ) {
							this.openMarkdownFile( file );
							return;
						}
						if ( event.shiftKey ) {
							this.beginEditingFromCell( cell );
						}
					} );
				} else if ( previousFile instanceof TFile ) {
					cell.addClass( 'is-linked' );
					cell.addClass( 'is-editable' );
					cell.dataset.canEdit = 'true';
					cell.dataset.editTitle = this.plugin.getMandalaTitle( file );
					cell.dataset.editSummary = String( summary );
					cell.setAttr( 'tabindex', '0' );
					this.registerCenterCellDrag(
						cell,
						previousFile,
						parentPosition,
						file
					);
					this.registerDragBackNavigation( cell, file, previousFile );
					cell.addEventListener( 'click', async ( event ) => {
						if ( this.isMobileCellClickSuppressed( file.path, 0 ) ) {
							return;
						}
						if ( await this.handleMobileTouchTarget( file, 0, file ) ) {
							return;
						}
						if ( event.altKey ) {
							this.openMarkdownFile( file );
						} else if ( event.shiftKey ) {
							this.beginEditingFromCell( cell );
						} else {
							this.navigateTo( previousFile );
						}
					} );
				} else if ( this.mode === 'sidebar' && parent ) {
					const parentFile = this.app.metadataCache.getFirstLinkpathDest( parent, file.path );
					cell.addClass( 'is-linked' );
					if ( parentFile ) {
						cell.addEventListener( 'click', async ( event ) => {
							if ( this.isMobileCellClickSuppressed( file.path, 0 ) ) {
								return;
							}
							if ( await this.handleMobileTouchTarget( file, 0, file ) ) {
								return;
							}
							if ( event.altKey ) {
								this.openMarkdownFile( file );
							} else {
								this.navigateTo( parentFile );
							}
						} );
					}
				}
				this.registerMobileTouchInteraction( cell, file, 0, file );
				continue;
			}

			const property = `mandala_${ position }`;
			const link = this.plugin.cleanLink( frontmatter[ property ] || '' );
			const linkedFile = link
				? this.app.metadataCache.getFirstLinkpathDest( link, file.path )
				: null;
			const linkedCache = linkedFile
				? this.app.metadataCache.getFileCache( linkedFile )
				: null;
			const linkedFrontmatter = linkedCache && linkedCache.frontmatter
				? linkedCache.frontmatter
				: {};
			const connectionType = linkedFile
				? this.plugin.getCellConnectionType( frontmatter, position, linkedFile )
				: '';
			const display = linkedFile ? this.plugin.cellText(frontmatter, position, linkedFile) : {title:'', summary:''};
			const linkedRole = String( linkedFrontmatter.mandala_role || '' )
				.trim()
				.toLowerCase();
			const linkedIsMandalaRoot = linkedFile instanceof TFile
				&& ( linkedRole === 'root' || this.plugin.isLegacyRootFile( linkedFile ) );
			this.registerCellPhotoDrop(cell, file, position);
			if ( ! linkedFile ) {
				this.registerEmptyCellDrop( cell, file, position );
			}

			if ( this.editingPosition === position ) {
				cell.addClass( 'is-editing' );
				const noteEditor = cell.createEl( 'h3', {
					text: linkedFile ? display.title : '',
					cls: 'mandala-engine-cell__note-editor',
					attr: {
						contenteditable: 'true',
						'data-placeholder': 'タイトル',
						spellcheck: 'false',
					},
				} );
				const summaryEditor = cell.createEl( 'p', {
					text: display.summary
						? String( display.summary )
						: '',
					cls: 'mandala-engine-cell__summary-editor',
					attr: {
						contenteditable: 'true',
						'data-placeholder': '要約文',
					},
				} );

				this.bindCellEditorKeys(noteEditor, summaryEditor);

				const actions = cell.createDiv( 'mandala-engine-cell__actions' );
				this.photoControls(actions, cell, file, position, frontmatter[property+'_image'], linkedFile ? connectionType : link ? 'missing' : '');
				const save = this.cellAction(actions, 'check', '保存', 'mod-cta');
				save.addEventListener( 'click', () => this.saveCurrentEditing() );

				if (!link && !frontmatter[property+'_image']) {
					const create = this.cellAction(actions, 'folder-plus', '新しいマンダラフォルダを作成');
					create.onclick = () => {
						if (this.loadingPhoto || this.photoDraft || this.savingPhoto)
							return new Notice('画像の編集を終えてから作成してください。');
						new CreateMandalaModal(this, file, position, this.getEditorValues() || {}).open();
					};
				}

				if ( linkedFile ) {
					const remove = this.cellAction(actions, 'trash-2', 'セルを削除');
					remove.addEventListener( 'click', () => {
						this.confirmCellRemoval(file, position, linkedFile, connectionType);
					} );
				}

				const cancel = this.cellAction(actions, 'x', 'キャンセル');
				cancel.addEventListener( 'click', () => this.requestExitEditing() );
				continue;
			}

			if (!link && !frontmatter[property+'_image']) {
				cell.addEventListener('contextmenu', event => {
					if (this.editingPosition !== null || cell.closest('.is-mobile')) return;
					event.preventDefault();
					event.stopPropagation();
					const menu = new Menu();
					menu.addItem(item => item.setTitle('新しいマンダラフォルダを作成').setIcon('folder-plus')
						.onClick(() => new CreateMandalaModal(this, file, position).open()));
					menu.showAtMouseEvent(event);
				});
			}
			this.registerCellReorder( cell, file, position, linkedFile );

			if ( linkedFile ) {
				const showsMarkdownIcon = (
					connectionType === 'reference'
					&& ! this.plugin.isMandalaStructureFile( linkedFile )
				) || await this.hasMarkdownBody( linkedFile );
				if ( showsMarkdownIcon ) {
					cell.addClass( 'is-reference-document' );
					this.createReferenceTitle(
						cell,
						linkedFile,
						display.title
					);
				} else {
					cellHeading(cell, display.title);
				}
				if ( display.summary ) {
					const linkedSummary = String( display.summary );
					cell.createEl( 'p', {
						text: linkedSummary,
						cls: this.isShortCellSummary( linkedSummary )
							? 'mandala-engine-cell__summary--short'
							: '',
					} );
				}
				cell.addClass( 'is-linked' );
			} else {
				cell.addClass( 'is-empty' );
			}
			cell.dataset.canEdit = 'true';
			if (mosaic) this.cellPhoto(cell, file, mosaic, false, !!linkedFile, CELL_ORDER.indexOf(position));
			else if (!frontmatter[property+'_hidden'] && frontmatter[property+'_image']) this.cellPhoto(cell, file, frontmatter[property+'_image'], false, !!linkedFile);
			cell.dataset.editTitle = linkedFile ? display.title : '';
			cell.dataset.editSummary = display.summary
				? String( display.summary )
				: '';
			cell.setAttr( 'tabindex', '0' );

			cell.addEventListener( 'click', async ( event ) => {
				if (
					this.suppressCellClick
					|| this.isMobileCellClickSuppressed( file.path, position )
				) {
					return;
				}
				if ( await this.handleMobileTouchTarget( file, position, linkedFile ) ) {
					return;
				}
				if ( event.shiftKey || ! linkedFile ) {
					await this.beginEditingFromCell( cell );
					return;
				}

				if ( linkedFile ) {
					if ( event.altKey ) {
						await this.openMarkdownFile( linkedFile );
					} else {
						await this.navigateTo( linkedFile, position );
					}
				}
			} );
			cell.addEventListener( 'keydown', async ( event ) => {
				if ( event.key === 'Enter' && ! event.metaKey && ! event.ctrlKey ) {
					event.preventDefault();
					if ( linkedFile ) {
						await this.navigateTo( linkedFile, position );
					} else {
						await this.beginEditingFromCell( cell );
					}
				}
			} );
			this.registerMobileTouchInteraction( cell, file, position, linkedFile );
		}

		for ( const cell of grid.querySelectorAll( '.mandala-engine-cell:not(.is-editing)' ) ) {
			if ( cell.scrollHeight > cell.clientHeight + 1 ) {
				cell.addClass( 'has-vertical-scroll' );
			}
		}

	}
}

module.exports = class MandalaEnginePlugin extends Plugin {
	async onload() {
		this.settings = Object.assign( {}, DEFAULT_SETTINGS, await this.loadData() );
		this.metadataCheckedPaths = new Set();
		this.rootAutoOpenBypassPaths = new Set();
		this.rootAutoOpeningPaths = new Set();
		this.cellOperationHistory = [];
		this.explorerContextPath = '';
		this.explorerRootPath = '';
		this.explorerOwnerLeaf = null;
		this.registerView( VIEW_TYPE, ( leaf ) => new MandalaEngineView( leaf, this ) );
		this.registerView(
			EXPLORER_VIEW_TYPE,
			( leaf ) => new MandalaExplorerView( leaf, this )
		);
		this.addSettingTab( new MandalaEngineSettingTab( this.app, this ) );

		this.addRibbonIcon( 'layout-grid', 'Open Mandala Engine', () => {
			this.activateMainView();
		} );
		this.addRibbonIcon( 'list-tree', 'Open Mandala Explorer', () => {
			this.activateExplorerView();
		} );

		this.addCommand( {
			id: 'open-mandala-engine-main',
			name: 'Open Mandala in main workspace',
			callback: () => this.activateMainView(),
		} );

		this.addCommand( {
			id: 'open-mandala-engine-sidebar',
			name: 'Open Mandala in sidebar',
			callback: () => this.activateSidebarView(),
		} );

		this.addCommand( {
			id: 'open-mandala-explorer',
			name: 'Open Mandala Explorer in sidebar',
			callback: () => this.activateExplorerView(),
		} );

		this.addCommand( {
			id: 'undo-last-mandala-cell-operation',
			name: 'Undo last Mandala cell move or swap',
			checkCallback: ( checking ) => {
				const canUndo = this.cellOperationHistory.length > 0;
				if ( canUndo && ! checking ) {
					void this.undoLastCellOperation();
				}
				return canUndo;
			},
		} );

		// A folder move may also emit a rename per descendant. Batch them.
		this.movesStopped = false;
		this.mandalaMoves = new Map();
		this.moveWork = Promise.resolve();
		this.registerEvent(this.app.vault.on('rename', (entry, previous) => {
			if (!previous || !entry || previous === entry.path) return;
			this.mandalaMoves.set(previous.normalize('NFC'), entry);
			clearTimeout(this.moveTimer);
			this.moveTimer = setTimeout(() => {
				const batch = this.mandalaMoves;
				this.mandalaMoves = new Map();
				this.moveWork = this.moveWork.then(() => this.followMandalaMoves(batch)).catch(error => {
					console.error('Mandala Engine rename', error);
					new Notice('マンダラの移動後のリンク更新に失敗しました。');
				});
			}, 450);
		}));
		this.register(() => {
			clearTimeout(this.moveTimer);
			this.movesStopped = true;
		});

		this.registerEvent( this.app.workspace.on( 'file-open', ( file ) => {
			void this.handleRootFileOpen( file, null ).catch( ( error ) => {
				console.error( 'Mandala Engine note auto-open failed:', error );
				new Notice( 'MandalaノートをMandala Engineで開けませんでした。' );
			} );
		} ) );

		this.registerEvent( this.app.workspace.on( 'active-leaf-change', ( leaf ) => {
			const file = leaf && leaf.view ? leaf.view.file : null;
			void this.handleRootFileOpen( file, leaf ).catch( ( error ) => {
				console.error( 'Mandala Engine active note auto-open failed:', error );
				new Notice( 'MandalaノートをMandala Engineで開けませんでした。' );
			} );
		} ) );
	}

	async onunload() {
		this.app.workspace.detachLeavesOfType( VIEW_TYPE );
		this.app.workspace.detachLeavesOfType( EXPLORER_VIEW_TYPE );
	}

	isMandalaStructureFile( file ) {
		if ( ! ( file instanceof TFile ) || file.extension !== 'md' ) {
			return false;
		}
		const cache = this.app.metadataCache.getFileCache( file );
		const frontmatter = cache && cache.frontmatter ? cache.frontmatter : {};
		const role = String( frontmatter.mandala_role || '' ).trim().toLowerCase();
		if ( role === 'root' || role === 'child' || this.isLegacyRootFile( file ) ) {
			return true;
		}
		for ( let position = 1; position <= 8; position += 1 ) {
			if ( this.cleanLink( frontmatter[ `mandala_${ position }` ] || '' ) ) {
				return true;
			}
		}
		return false;
	}

	getMandalaRootFiles() {
		return this.app.vault.getMarkdownFiles()
			.filter( ( file ) => (
				this.isMandalaStructureFile( file )
				&& this.getMandalaRole( file ) === 'root'
			) )
			.sort( ( left, right ) => this.getMandalaTitle( left ).localeCompare(
				this.getMandalaTitle( right ),
				'ja'
			) );
	}

	setExplorerContext( file, rootFile = null, ownerLeaf = null ) {
		if ( ! ( file instanceof TFile ) || ! this.isMandalaStructureFile( file ) ) {
			return;
		}
		this.explorerContextPath = file.path;
		const resolvedRoot = rootFile instanceof TFile
			? rootFile
			: this.getMandalaRootFile( file );
		this.explorerRootPath = resolvedRoot instanceof TFile ? resolvedRoot.path : '';
		if (
			ownerLeaf
			&& ownerLeaf.view instanceof MandalaEngineView
			&& ownerLeaf.view.mode === 'main'
		) {
			this.explorerOwnerLeaf = ownerLeaf;
		}
		for ( const leaf of this.app.workspace.getLeavesOfType( EXPLORER_VIEW_TYPE ) ) {
			if ( leaf.view && typeof leaf.view.setSourceFile === 'function' ) {
				leaf.view.setSourceFile( file, resolvedRoot );
			}
		}
	}

	setExplorerSelection( file ) {
		if ( ! ( file instanceof TFile ) ) {
			return;
		}
		for ( const leaf of this.app.workspace.getLeavesOfType( EXPLORER_VIEW_TYPE ) ) {
			if ( leaf.view && typeof leaf.view.setSelectedFile === 'function' ) {
				leaf.view.setSelectedFile( file );
			}
		}
	}

	getExplorerContextFile() {
		const activeLeaf = this.app.workspace.activeLeaf;
		if (
			activeLeaf
			&& activeLeaf.view instanceof MandalaEngineView
			&& activeLeaf.view.mode === 'main'
		) {
			const currentFile = activeLeaf.view.getCurrentFile();
			if ( currentFile instanceof TFile ) {
				return currentFile;
			}
		}
		const activeFile = this.app.workspace.getActiveFile();
		if ( activeFile instanceof TFile && this.isMandalaStructureFile( activeFile ) ) {
			return activeFile;
		}
		const remembered = this.explorerContextPath
			? this.app.vault.getAbstractFileByPath( this.explorerContextPath )
			: null;
		return remembered instanceof TFile ? remembered : null;
	}

	async activateExplorerView() {
		let leaf = this.app.workspace.getLeavesOfType( EXPLORER_VIEW_TYPE )[ 0 ];
		if ( ! leaf ) {
			leaf = this.app.workspace.getRightLeaf( false );
			await leaf.setViewState( {
				type: EXPLORER_VIEW_TYPE,
				active: true,
				state: {
					sourcePath: this.getExplorerContextFile()?.path || '',
					rootPath: this.explorerRootPath,
				},
			} );
		}
		this.app.workspace.revealLeaf( leaf );
	}

	async openFileFromExplorer( file, treePath = [] ) {
		const mainLeaves = this.app.workspace.getLeavesOfType( VIEW_TYPE ).filter(
			( candidate ) => candidate.view && candidate.view.mode === 'main'
		);
		let leaf = mainLeaves.find(
			( candidate ) => candidate === this.explorerOwnerLeaf
		) || mainLeaves.find( ( candidate ) => (
			candidate.view
			&& Array.isArray( candidate.view.track )
			&& candidate.view.track[ 0 ] === this.explorerRootPath
		) );
		if ( leaf && leaf.view instanceof MandalaEngineView ) {
			await leaf.view.navigateToTrack( file, treePath );
			this.explorerOwnerLeaf = leaf;
			const trackRoot = leaf.view.track.length
				? this.app.vault.getAbstractFileByPath( leaf.view.track[ 0 ] )
				: null;
			this.setExplorerContext( file, trackRoot, leaf );
			this.app.workspace.setActiveLeaf( leaf, { focus: true } );
			return;
		}
		if ( ! leaf ) {
			leaf = this.app.workspace.getLeaf( 'tab' );
		}
		await this.openMandalaForFile( file, leaf, false );
		this.setExplorerContext( file, null, leaf );
	}

	async openReferenceFromExplorer( file ) {
		this.setExplorerSelection( file );
		this.bypassNextRootAutoOpen( file );
		const leaf = this.app.workspace.getLeaf( 'tab' );
		await leaf.openFile( file );
		this.app.workspace.revealLeaf( leaf );
	}

	async setCellColorMode( mode ) {
		this.settings.cellColorMode = [ 'odd-gray', 'even-gray' ].includes( mode )
			? mode
			: 'all-white';
		await this.saveData( this.settings );
		await this.refreshViews();
	}

	async setThemeMode( mode ) {
		this.settings.themeMode = [ 'auto', 'light', 'dark' ].includes( mode )
			? mode
			: 'auto';
		await this.saveData( this.settings );
		await this.refreshViews();
	}

	async setColorSource( source ) {
		this.settings.colorSource = source === 'obsidian' ? 'obsidian' : 'mandala';
		await this.saveData( this.settings );
		await this.refreshViews();
	}

	async setStandardColor( settingKey, color ) {
		const allowedKeys = [
			'lightBackgroundColor',
			'lightCellColor',
			'lightGrayCellColor',
			'darkBackgroundColor',
			'darkCellColor',
			'darkGrayCellColor',
		];
		if ( ! allowedKeys.includes( settingKey ) ) {
			return;
		}
		const cleanColor = this.getHexColor( color, '' );
		if ( ! cleanColor ) {
			new Notice( '標準カラーを保存できませんでした。' );
			return;
		}
		this.settings[ settingKey ] = cleanColor;
		await this.saveData( this.settings );
		await this.refreshViews();
	}

	async setAutoOpenRootNotes( enabled ) {
		this.settings.autoOpenRootNotes = Boolean( enabled );
		await this.saveData( this.settings );
	}

	bypassNextRootAutoOpen( file ) {
		if ( ! ( file instanceof TFile ) ) {
			return;
		}
		this.rootAutoOpenBypassPaths.add( file.path );
		setTimeout( () => {
			this.rootAutoOpenBypassPaths.delete( file.path );
		}, 2000 );
	}

	async handleRootFileOpen( file, preferredLeaf = null ) {
		if (
			! this.settings.autoOpenRootNotes
			|| ! ( file instanceof TFile )
			|| file.extension !== 'md'
		) {
			return;
		}
		if ( this.rootAutoOpenBypassPaths.has( file.path ) ) {
			return;
		}

		const cache = this.app.metadataCache.getFileCache( file );
		const frontmatter = cache && cache.frontmatter ? cache.frontmatter : {};
		const role = String( frontmatter.mandala_role || '' ).trim().toLowerCase();
		const canAutoOpen = role === 'root'
			|| ( this.isInMandalaFolder( file ) && role === 'child' );
		if ( ! canAutoOpen ) {
			return;
		}
		if ( this.rootAutoOpeningPaths.has( file.path ) ) {
			return;
		}

		let leaf = null;
		for ( let attempt = 0; attempt < 8; attempt += 1 ) {
			const candidates = [ preferredLeaf, this.app.workspace.activeLeaf ];
			leaf = candidates.find( ( candidate ) => {
				const candidateFile = candidate && candidate.view ? candidate.view.file : null;
				return candidate
					&& candidate.view.getViewType() === 'markdown'
					&& candidateFile instanceof TFile
					&& candidateFile.path === file.path;
			} ) || null;
			if ( leaf ) {
				break;
			}
			await new Promise( ( resolve ) => setTimeout( resolve, 25 ) );
		}
		if ( ! leaf ) {
			return;
		}
		if ( this.rootAutoOpeningPaths.has( file.path ) ) {
			return;
		}

		this.rootAutoOpeningPaths.add( file.path );
		try {
			await this.openMandalaForFile( file, leaf, false );
			this.activateMandalaLeafAfterTransition( leaf, file );
		} finally {
			this.rootAutoOpeningPaths.delete( file.path );
		}
	}

	activateMandalaLeafAfterTransition( leaf, file ) {
		if ( ! leaf || ! ( file instanceof TFile ) ) {
			return;
		}
		const activateIfCurrent = () => {
			if (
				leaf.view instanceof MandalaEngineView
				&& leaf.view.mode === 'main'
				&& leaf.view.getCurrentFile()?.path === file.path
			) {
				this.app.workspace.setActiveLeaf( leaf, { focus: true } );
			}
		};
		const ownerWindow = this.app.workspace.containerEl?.ownerDocument?.defaultView;
		if ( ! ownerWindow ) {
			activateIfCurrent();
			return;
		}
		// Obsidian finishes the original Markdown-link activation after file-open.
		// Activate the converted Mandala once, after that transition has settled.
		ownerWindow.setTimeout( activateIfCurrent, 60 );
	}

	hasValidMandalaTrackRoot( track ) {
		const rootPath = Array.isArray( track ) && track.length ? track[ 0 ] : '';
		const rootFile = rootPath
			? this.app.vault.getAbstractFileByPath( rootPath )
			: null;
		if ( ! ( rootFile instanceof TFile ) ) {
			return false;
		}
		const cache = this.app.metadataCache.getFileCache( rootFile );
		const frontmatter = cache && cache.frontmatter ? cache.frontmatter : {};
		return String( frontmatter.mandala_role || '' ).trim().toLowerCase() === 'root';
	}

	async restoreLeafAsMarkdown( leaf, file ) {
		this.bypassNextRootAutoOpen( file );
		await leaf.setViewState( {
			type: 'markdown',
			active: true,
			state: { file: file.path },
		} );
		this.app.workspace.revealLeaf( leaf );
	}

	async openMandalaForFile( file, leaf, initialize = false ) {
		if ( initialize ) {
			await this.ensureMandalaMetadata( [ file ], true );
			await this.renameRootFileToTitle(
				file,
				this.getMandalaTitle( file ),
				true
			);
		}
		const initialTrack = this.getParentTrack( file );
		await leaf.setViewState( {
			type: VIEW_TYPE,
			active: true,
			state: {
				mode: 'main',
				sourcePath: file.path,
				track: initialTrack,
				explicitOpen: initialize,
			},
		} );
		this.app.workspace.revealLeaf( leaf );
	}

	async activateMainView() {
		const file = this.app.workspace.getActiveFile();
		if ( ! file || file.extension !== 'md' ) {
			new Notice( 'Open a Markdown note first.' );
			return;
		}

		const activeLeaf = this.app.workspace.activeLeaf;
		const activeLeafFile = activeLeaf && activeLeaf.view
			? activeLeaf.view.file
			: null;
		const leaf = activeLeaf
			&& activeLeaf.view.getViewType() === 'markdown'
			&& activeLeafFile instanceof TFile
			&& activeLeafFile.path === file.path
				? activeLeaf
				: this.app.workspace.getLeaf( true );
		await this.openMandalaForFile( file, leaf, true );
	}

	async activateSidebarView() {
		let leaf = this.app.workspace.getLeavesOfType( VIEW_TYPE ).find(
			( candidate ) => candidate.view && candidate.view.mode === 'sidebar'
		);
		if ( ! leaf ) {
			leaf = this.app.workspace.getRightLeaf( false );
			await leaf.setViewState( {
				type: VIEW_TYPE,
				active: true,
				state: { mode: 'sidebar' },
			} );
		}
		this.app.workspace.revealLeaf( leaf );
	}

	cleanLink( value ) {
		return String( value || '' )
			.replace( /^\[\[/, '' )
			.replace( /\]\]$/, '' )
			.split( '|' )[ 0 ]
			.trim();
	}

	getParentTrack( file ) {
		const trackFromCurrent = [];
		const visited = new Set();
		let currentFile = file;

		while ( currentFile instanceof TFile && trackFromCurrent.length < 100 ) {
			if ( visited.has( currentFile.path ) ) {
				return [ file.path ];
			}
			visited.add( currentFile.path );
			trackFromCurrent.push( currentFile.path );

			const cache = this.app.metadataCache.getFileCache( currentFile );
			const frontmatter = cache && cache.frontmatter ? cache.frontmatter : {};
			const parentLink = this.getMandalaParentLink( frontmatter, currentFile );
			if ( ! parentLink ) {
				break;
			}

			const parentFile = this.app.metadataCache.getFirstLinkpathDest(
				parentLink,
				currentFile.path
			);
			if ( ! ( parentFile instanceof TFile ) || parentFile.extension !== 'md' ) {
				break;
			}
			currentFile = parentFile;
		}

		if ( trackFromCurrent.length >= 100 ) {
			return [ file.path ];
		}
		return trackFromCurrent.reverse();
	}

	getMandalaTitle( file ) {
		const cache = this.app.metadataCache.getFileCache( file );
		const frontmatter = cache && cache.frontmatter ? cache.frontmatter : {};
		return String( frontmatter.mandala_title || file.basename ).trim();
	}

	async waitForFileMetadata( file, predicate, timeout = 1000 ) {
		const startedAt = Date.now();
		while ( Date.now() - startedAt < timeout ) {
			const cache = this.app.metadataCache.getFileCache( file );
			const frontmatter = cache && cache.frontmatter ? cache.frontmatter : {};
			if ( predicate( frontmatter ) ) {
				return true;
			}
			await new Promise( ( resolve ) => setTimeout( resolve, 25 ) );
		}
		return false;
	}

	isLegacyRootFile( file ) {
		return file instanceof TFile
			&& /^mandala_.+_0 \d{4}-\d{2}-\d{2}(?:_\d+)?$/.test( file.basename );
	}

	ensureIndependentRole( frontmatter ) {
		// A reference does not establish a parent. Keep existing roles and parent links.
		if ( ! String( frontmatter.mandala_role ?? '' ).trim()
			&& ! String( frontmatter.mandala_parent ?? '' ).trim() ) {
			frontmatter.mandala_role = 'root';
		}
	}

	getMandalaRoleFromFrontmatter( frontmatter, file = null ) {
		const role = String( frontmatter.mandala_role || '' ).trim().toLowerCase();
		if ( role === 'root' || role === 'child' ) {
			return role;
		}
		if ( this.isLegacyRootFile( file ) ) {
			return 'root';
		}
		return this.cleanLink( frontmatter.mandala_parent || '' ) ? 'child' : 'root';
	}

	getMandalaRole( file ) {
		const cache = this.app.metadataCache.getFileCache( file );
		const frontmatter = cache && cache.frontmatter ? cache.frontmatter : {};
		return this.getMandalaRoleFromFrontmatter( frontmatter, file );
	}

	getMandalaParentLink( frontmatter, file = null ) {
		return this.getMandalaRoleFromFrontmatter( frontmatter, file ) === 'child'
			? this.cleanLink( frontmatter.mandala_parent || '' )
			: '';
	}

	cellText( fm, position, target ) {
		const key = 'mandala_' + position;
		const local = this.getCellConnectionType(fm, position, target) === 'reference';
		const meta = this.app.metadataCache.getFileCache(target)?.frontmatter || {};
		const title = local && fm[key+'_title'];
		const summary = local ? fm[key+'_summary'] : undefined;
		return {
			title: typeof title === 'string' && title.trim() ? title.trim() : this.getMandalaTitle(target),
			summary: typeof summary === 'string' ? summary : String(meta.mandala_summary || ''),
		};
	}

	setCellText( fm, key, title, summary ) {
		for (const [suffix, value] of [['_title', title], ['_summary', summary]]) {
			if (typeof value === 'string') fm[key+suffix] = value;
			else delete fm[key+suffix];
		}
	}

	getCellConnectionType( frontmatter, position, linkedFile = null ) {
		const type = String( frontmatter[ `mandala_${ position }_type` ] || '' )
			.trim()
			.toLowerCase();
		if ( type === 'child' || type === 'reference' ) {
			return type;
		}
		if ( linkedFile instanceof TFile ) {
			const linkedCache = this.app.metadataCache.getFileCache( linkedFile );
			const linkedFrontmatter = linkedCache && linkedCache.frontmatter
				? linkedCache.frontmatter
				: {};
			const linkedRole = String( linkedFrontmatter.mandala_role || '' )
				.trim()
				.toLowerCase();
			if ( linkedRole === 'child' || linkedFile.basename.startsWith( 'mandala_' ) ) {
				return 'child';
			}
		}
		return 'reference';
	}

	findCellPositionLinkingTo( sourceFile, linkedFile ) {
		if ( ! ( sourceFile instanceof TFile ) || ! ( linkedFile instanceof TFile ) ) {
			return -1;
		}
		const cache = this.app.metadataCache.getFileCache( sourceFile );
		const frontmatter = cache && cache.frontmatter ? cache.frontmatter : {};
		for ( let position = 1; position <= 8; position += 1 ) {
			const link = this.cleanLink( frontmatter[ `mandala_${ position }` ] || '' );
			if ( ! link ) {
				continue;
			}
			const candidate = this.app.metadataCache.getFirstLinkpathDest(
				link,
				sourceFile.path
			);
			if ( candidate instanceof TFile && candidate.path === linkedFile.path ) {
				return position;
			}
		}
		return -1;
	}

	isFileWithinMandalaBranch( candidateFile, branchRootFile ) {
		if ( ! ( candidateFile instanceof TFile ) || ! ( branchRootFile instanceof TFile ) ) {
			return false;
		}
		const visited = new Set();
		const pending = [ branchRootFile ];
		while ( pending.length ) {
			const current = pending.pop();
			if ( ! ( current instanceof TFile ) || visited.has( current.path ) ) {
				continue;
			}
			if ( current.path === candidateFile.path ) {
				return true;
			}
			visited.add( current.path );
			const cache = this.app.metadataCache.getFileCache( current );
			const frontmatter = cache && cache.frontmatter ? cache.frontmatter : {};
			for ( let position = 1; position <= 8; position += 1 ) {
				const link = this.cleanLink( frontmatter[ `mandala_${ position }` ] || '' );
				if ( ! link ) {
					continue;
				}
				const linkedFile = this.app.metadataCache.getFirstLinkpathDest(
					link,
					current.path
				);
				if ( linkedFile instanceof TFile && ! visited.has( linkedFile.path ) ) {
					pending.push( linkedFile );
				}
			}
		}
		return false;
	}

	hasCompleteCellConnectionTypes( file, frontmatter ) {
		for ( let position = 1; position <= 8; position += 1 ) {
			const link = this.cleanLink( frontmatter[ `mandala_${ position }` ] || '' );
			const type = String( frontmatter[ `mandala_${ position }_type` ] || '' )
				.trim()
				.toLowerCase();
			if ( link && ! [ 'child', 'reference' ].includes( type ) ) {
				return false;
			}
			if ( ! link && type ) {
				return false;
			}
		}
		return true;
	}

	getMandalaColorMode( file ) {
		const cache = this.app.metadataCache.getFileCache( file );
		const frontmatter = cache && cache.frontmatter ? cache.frontmatter : {};
		const mode = String( frontmatter.mandala_color_mode || 'inherit' );
		return [ 'all-white', 'odd-gray', 'even-gray' ].includes( mode )
			? mode
			: 'inherit';
	}

	getMandalaRootFile( file ) {
		const visited = new Set();
		let currentFile = file;
		let rootFile = file;

		while ( currentFile instanceof TFile && ! visited.has( currentFile.path ) ) {
			visited.add( currentFile.path );
			rootFile = currentFile;
			const cache = this.app.metadataCache.getFileCache( currentFile );
			const frontmatter = cache && cache.frontmatter ? cache.frontmatter : {};
			const parentLink = this.getMandalaParentLink( frontmatter, currentFile );
			if ( ! parentLink ) {
				break;
			}
			const parentFile = this.app.metadataCache.getFirstLinkpathDest(
				parentLink,
				currentFile.path
			);
			if ( ! ( parentFile instanceof TFile ) || parentFile.extension !== 'md' ) {
				break;
			}
			currentFile = parentFile;
		}

		return rootFile;
	}

	getMandalaThemeMode( file ) {
		const rootFile = this.getMandalaRootFile( file );
		const cache = this.app.metadataCache.getFileCache( rootFile );
		const frontmatter = cache && cache.frontmatter ? cache.frontmatter : {};
		const mode = String( frontmatter.mandala_theme || 'inherit' ).trim().toLowerCase();
		return [ 'auto', 'light', 'dark' ].includes( mode ) ? mode : 'inherit';
	}

	getEffectiveMandalaThemeMode( file ) {
		const mode = this.getMandalaThemeMode( file );
		return mode === 'inherit' ? this.settings.themeMode : mode;
	}

	resolveMandalaTheme( mode ) {
		if ( mode === 'light' || mode === 'dark' ) {
			return mode;
		}
		const body = this.app.workspace.containerEl.ownerDocument.body;
		return body && body.classList.contains( 'theme-dark' ) ? 'dark' : 'light';
	}

	getThemeModeLabel( mode, resolvedMode = this.resolveMandalaTheme( mode ) ) {
		if ( mode === 'auto' ) {
			return `自動（${ resolvedMode === 'dark' ? 'ダーク' : 'ライト' }）`;
		}
		return mode === 'dark' ? 'ダーク' : 'ライト';
	}

	async setMandalaRootTheme( file, mode ) {
		const cleanMode = [ 'inherit', 'auto', 'light', 'dark' ].includes( mode )
			? mode
			: 'inherit';
		const rootFile = this.getMandalaRootFile( file );
		await this.app.fileManager.processFrontMatter( rootFile, ( frontmatter ) => {
			frontmatter.mandala_theme = cleanMode;
		} );
		await this.refreshViews();
	}

	getHexColor( value, fallback ) {
		const color = String( value || '' ).trim().toLowerCase();
		return /^#[0-9a-f]{6}$/.test( color ) ? color : fallback;
	}

	getStandardColors( resolvedTheme = 'light' ) {
		const isDark = resolvedTheme === 'dark';
		return {
			background: this.getHexColor(
				this.settings[ isDark ? 'darkBackgroundColor' : 'lightBackgroundColor' ],
				isDark ? DEFAULT_DARK_BACKGROUND_COLOR : DEFAULT_BACKGROUND_COLOR
			),
			cell: this.getHexColor(
				this.settings[ isDark ? 'darkCellColor' : 'lightCellColor' ],
				isDark ? '#2d3036' : '#ffffff'
			),
			grayCell: this.getHexColor(
				this.settings[ isDark ? 'darkGrayCellColor' : 'lightGrayCellColor' ],
				isDark ? DEFAULT_DARK_GRAY_CELL_COLOR : DEFAULT_GRAY_CELL_COLOR
			),
		};
	}

	getMandalaColors( file, resolvedTheme = 'light' ) {
		const rootFile = this.getMandalaRootFile( file );
		const cache = this.app.metadataCache.getFileCache( rootFile );
		const frontmatter = cache && cache.frontmatter ? cache.frontmatter : {};
		const standardColors = this.getStandardColors( resolvedTheme );
		const page = this.app.metadataCache.getFileCache( file )?.frontmatter;
		const pageBackground = this.getHexColor( page?.mandala_page_background_color, '' );
		const rootColor = this.getHexColor( frontmatter.mandala_background_color, '' );
		const rootBackground = rootColor || standardColors.background;
		return {
			pageBackground,
			rootBackground,
			background: pageBackground || rootBackground,
			cell: standardColors.cell,
			grayCell: this.getHexColor(
				frontmatter.mandala_gray_cell_color,
				standardColors.grayCell
			),
			hasCustomBackground: Boolean( pageBackground || rootColor ),
			hasCustomGrayCell: Boolean(
				this.getHexColor( frontmatter.mandala_gray_cell_color, '' )
			),
		};
	}

	async setPageBackground( file, value ) {
		const color = this.getHexColor( value, '' );
		if ( value !== null && ! color ) return new Notice( '背景色が正しくありません。' );
		try {
			await this.app.fileManager.processFrontMatter( file, fm => {
				if ( color ) fm.mandala_page_background_color = color;
				else delete fm.mandala_page_background_color;
			} );
			await this.waitForFileMetadata( file, fm => ( fm.mandala_page_background_color ?? '' ) === color );
			await this.refreshViews();
		} catch ( error ) {
			console.error( error );
			new Notice( 'ページの背景色を更新できませんでした。' );
		}
	}

	async setMandalaRootColor( file, property, color ) {
		if ( ! [ 'mandala_background_color', 'mandala_gray_cell_color' ].includes( property ) ) {
			return;
		}
		const cleanColor = this.getHexColor( color, '' );
		if ( ! cleanColor ) {
			new Notice( '色を保存できませんでした。' );
			return;
		}
		const rootFile = this.getMandalaRootFile( file );
		await this.app.fileManager.processFrontMatter( rootFile, ( frontmatter ) => {
			frontmatter[ property ] = cleanColor;
		} );
		await this.refreshViews();
	}

	async resetMandalaRootColors( file ) {
		const rootFile = this.getMandalaRootFile( file );
		await this.app.fileManager.processFrontMatter( rootFile, ( frontmatter ) => {
			delete frontmatter.mandala_background_color;
			delete frontmatter.mandala_gray_cell_color;
		} );
		await this.refreshViews();
	}

	getMandalaBackgroundImage( file ) {
		const rootFile = this.getMandalaRootFile( file );
		const cache = this.app.metadataCache.getFileCache( rootFile );
		const frontmatter = cache && cache.frontmatter ? cache.frontmatter : {};
		const link = this.cleanLink( frontmatter.mandala_background_image || '' );
		const exactFile = link ? this.app.vault.getAbstractFileByPath( link ) : null;
		const imageFile = exactFile instanceof TFile
			? exactFile
			: link
				? this.app.metadataCache.getFirstLinkpathDest( link, rootFile.path )
				: null;
		const rawOpacity = Number( frontmatter.mandala_background_image_opacity );
		const opacity = Number.isFinite( rawOpacity )
			? Math.min( 1, Math.max( 0.1, rawOpacity ) )
			: 0.3;
		return {
			file: imageFile instanceof TFile ? imageFile : null,
			opacity,
		};
	}

	async setMandalaBackgroundImage( file, imageFile ) {
		if ( ! ( imageFile instanceof TFile ) ) {
			return;
		}
		const rootFile = this.getMandalaRootFile( file );
		await this.app.fileManager.processFrontMatter( rootFile, ( frontmatter ) => {
			this.ensureIndependentRole( frontmatter );
			frontmatter.mandala_background_image = `[[${ imageFile.path }]]`;
			if ( ! Number.isFinite( Number( frontmatter.mandala_background_image_opacity ) ) ) {
				frontmatter.mandala_background_image_opacity = 0.3;
			}
		} );
		await this.waitForFileMetadata( rootFile, ( frontmatter ) => (
			this.cleanLink( frontmatter.mandala_background_image || '' ) === imageFile.path
		) );
		new Notice( `背景画像を「${ imageFile.name }」に設定しました。` );
		await this.refreshViews();
	}

	async setMandalaBackgroundImageOpacity( file, opacity ) {
		const cleanOpacity = Math.min( 1, Math.max( 0.1, Number( opacity ) || 0.3 ) );
		const rootFile = this.getMandalaRootFile( file );
		await this.app.fileManager.processFrontMatter( rootFile, ( frontmatter ) => {
			if ( frontmatter.mandala_background_image ) {
				frontmatter.mandala_background_image_opacity = Number(
					cleanOpacity.toFixed( 2 )
				);
			}
		} );
		await this.waitForFileMetadata( rootFile, ( frontmatter ) => (
			Math.abs(
				Number( frontmatter.mandala_background_image_opacity ) - cleanOpacity
			) < 0.011
		) );
		await this.refreshViews();
	}

	async clearMandalaBackgroundImage( file ) {
		const rootFile = this.getMandalaRootFile( file );
		await this.app.fileManager.processFrontMatter( rootFile, ( frontmatter ) => {
			delete frontmatter.mandala_background_image;
			delete frontmatter.mandala_background_image_opacity;
		} );
		await this.waitForFileMetadata( rootFile, ( frontmatter ) => (
			! frontmatter.mandala_background_image
		) );
		new Notice( '背景画像を解除しました。' );
		await this.refreshViews();
	}

	getEffectiveCellColorMode( file ) {
		const visited = new Set();
		let currentFile = file;

		while ( currentFile instanceof TFile && ! visited.has( currentFile.path ) ) {
			visited.add( currentFile.path );
			const mode = this.getMandalaColorMode( currentFile );
			if ( mode !== 'inherit' ) {
				return mode;
			}

			const cache = this.app.metadataCache.getFileCache( currentFile );
			const frontmatter = cache && cache.frontmatter ? cache.frontmatter : {};
			const parentLink = this.getMandalaParentLink( frontmatter, currentFile );
			if ( ! parentLink ) {
				break;
			}
			const parentFile = this.app.metadataCache.getFirstLinkpathDest(
				parentLink,
				currentFile.path
			);
			if ( ! ( parentFile instanceof TFile ) ) {
				break;
			}
			currentFile = parentFile;
		}

		return this.settings.cellColorMode;
	}

	getColorModeLabel( mode ) {
		return {
			'all-white': 'すべて白',
			'odd-gray': '1・3・5・7',
			'even-gray': '2・4・6・8',
		}[ mode ] || 'すべて白';
	}

	async setMandalaColorMode( file, mode ) {
		const cleanMode = [ 'inherit', 'all-white', 'odd-gray', 'even-gray' ].includes( mode )
			? mode
			: 'inherit';
		await this.app.fileManager.processFrontMatter( file, ( frontmatter ) => {
			frontmatter.mandala_color_mode = cleanMode;
		} );
		await this.refreshViews();
	}

	hasMandalaCategory( categories ) {
		const values = Array.isArray( categories ) ? categories : [ categories ];
		return values.some(
			( value ) => this.cleanLink( value ).toLowerCase() === 'mandala'
		);
	}

	async ensureMandalaMetadata( files, force = false ) {
		for ( const file of files ) {
			if (
				! ( file instanceof TFile )
				|| ( ! force && this.metadataCheckedPaths.has( file.path ) )
			) {
				continue;
			}

			const cache = this.app.metadataCache.getFileCache( file );
			const frontmatter = cache && cache.frontmatter ? cache.frontmatter : {};
			const hasTitle = typeof frontmatter.mandala_title === 'string'
				&& frontmatter.mandala_title.trim();
			const hasCategory = this.hasMandalaCategory( frontmatter.categories );
			const hasCreated = Boolean( frontmatter.created );
			const hasColorMode = Boolean( frontmatter.mandala_color_mode );
			const hasRole = [ 'root', 'child' ].includes(
				String( frontmatter.mandala_role || '' ).trim().toLowerCase()
			);
			const hasTheme = String( frontmatter.mandala_role || '' ).trim().toLowerCase() !== 'root'
				|| [ 'inherit', 'auto', 'light', 'dark' ].includes(
					String( frontmatter.mandala_theme || '' ).trim().toLowerCase()
				);
			const hasStaleRootParent = String( frontmatter.mandala_role || '' )
				.trim()
				.toLowerCase() === 'root'
				&& Boolean( this.cleanLink( frontmatter.mandala_parent || '' ) );
			const hasCellTypes = this.hasCompleteCellConnectionTypes( file, frontmatter );
			if (
				hasTitle
				&& hasCategory
				&& hasCreated
				&& hasColorMode
				&& hasRole
				&& hasTheme
				&& ! hasStaleRootParent
				&& hasCellTypes
			) {
				this.metadataCheckedPaths.add( file.path );
				continue;
			}

			this.metadataCheckedPaths.add( file.path );
			try {
				await this.app.fileManager.processFrontMatter( file, ( metadata ) => {
					metadata.mandala_role = this.getMandalaRoleFromFrontmatter( metadata, file );
					if ( metadata.mandala_role === 'root' ) {
						delete metadata.mandala_parent;
						if ( ! [ 'inherit', 'auto', 'light', 'dark' ].includes(
							String( metadata.mandala_theme || '' ).trim().toLowerCase()
						) ) {
							metadata.mandala_theme = 'inherit';
						}
					}
					for ( let position = 1; position <= 8; position += 1 ) {
						const property = `mandala_${ position }`;
						const typeProperty = `${ property }_type`;
						const link = this.cleanLink( metadata[ property ] || '' );
						if ( ! link ) {
							delete metadata[ typeProperty ];
							continue;
						}
						const linkedFile = this.app.metadataCache.getFirstLinkpathDest(
							link,
							file.path
						);
						metadata[ typeProperty ] = this.getCellConnectionType(
							metadata,
							position,
							linkedFile
						);
					}
					if ( ! metadata.mandala_title ) {
						metadata.mandala_title = file.basename;
					}
					if ( ! metadata.created ) {
						metadata.created = this.getLocalDate();
					}
					if ( ! metadata.mandala_color_mode ) {
						metadata.mandala_color_mode = 'inherit';
					}

					if ( ! this.hasMandalaCategory( metadata.categories ) ) {
						const categories = Array.isArray( metadata.categories )
							? metadata.categories
							: metadata.categories
								? [ metadata.categories ]
								: [];
						categories.push( '[[Mandala]]' );
						metadata.categories = categories;
					}
				} );
			} catch ( error ) {
				this.metadataCheckedPaths.delete( file.path );
				console.error( 'Mandala Engine metadata update failed:', error );
				if ( force ) {
					new Notice( 'Mandalaプロパティを追加できませんでした。' );
				}
			}
		}
	}

	getLocalDate(now = new Date()) {
		const year = String( now.getFullYear() );
		const month = String( now.getMonth() + 1 ).padStart( 2, '0' );
		const day = String( now.getDate() ).padStart( 2, '0' );
		return `${ year }-${ month }-${ day }`;
	}

	getDateString( value ) {
		if ( value instanceof Date && ! Number.isNaN( value.getTime() ) ) {
			const year = String( value.getFullYear() );
			const month = String( value.getMonth() + 1 ).padStart( 2, '0' );
			const day = String( value.getDate() ).padStart( 2, '0' );
			return `${ year }-${ month }-${ day }`;
		}

		const match = String( value || '' ).match( /\d{4}-\d{2}-\d{2}/ );
		return match ? match[ 0 ] : this.getLocalDate();
	}

	getSafeFilePart( value, maxLength = 70 ) {
		const safe = String( value || '' ).replace(/<br\s*\/?>/gi, '')
			.replace( /[\\/:*?"<>|#[\]]/g, '-' )
			.replace( /\s+/g, ' ' )
			.trim()
			.replace( /[. ]+$/, '' );
		return safe.slice( 0, maxLength ) || 'untitled';
	}

	sitePrefix() {
		const path = this.settings?.publicFolder;
		if (typeof path !== 'string' || path.split('/').some(part => !part || part.startsWith('.') || part.includes('\\'))) return '';
		return path + '/';
	}

	isSiteNote( file ) {
		const prefix = this.sitePrefix();
		return !!prefix && file instanceof TFile && file.path.startsWith( prefix );
	}

	addFolderListOption(panel, file, local = false) {
		const key = local ? 'mandala_show_obsidian_list' : 'mandala_show_list';
		const row = panel.createDiv('mandala-engine-palette__color');
		const label = row.createEl('label');
		const target = local ? 'Obsidian' : 'Web';
		const box = label.createEl('input', {type:'checkbox', attr:{'aria-label':target + 'でフォルダ内の一覧を表示'}});
		label.createEl('span', {text:target});
		const value = this.app.metadataCache.getFileCache(file)?.frontmatter?.[key];
		box.checked = local ? value === true : value !== false;
		box.onchange = async () => {
			const enabled = box.checked;
			box.disabled = true;
			try {
				await this.app.fileManager.processFrontMatter(file, fm => {
					fm[key] = enabled;
				});
				await this.waitForFileMetadata(file, fm => fm[key] === enabled);
			} catch (error) {
				box.checked = !enabled;
				new Notice('一覧の表示設定を保存できませんでした。');
				console.error(error);
			} finally { box.disabled = false; }
		};
	}

	async createMandalaAt(source, position, input, summary = '') {
		const name = input.trim().normalize('NFC');
		if (!name || name.includes('/') || !Number.isInteger(position) || position < 1 || position > 8)
			throw Error('フォルダ名として使える名前を1つ入力してください。');
		const sourcePath = source.path;
		const site = this.isSiteNote(source);
		const prefix = site ? this.sitePrefix() : '';
		const parent = sourcePath.slice(prefix.length);
		const folder = this.resolveChildFolder(source, parent.slice(0,parent.lastIndexOf('/')+1) + name);
		const {vault,fileManager} = this.app;
		const key = 'mandala_' + position;
		const check = fm => {
			if (source.path !== sourcePath || vault.getAbstractFileByPath(sourcePath) !== source ||
				fm[key] || fm[key+'_image'] || fm[key+'_type'])
				throw Error('空のセルを選び直してください。');
		};
		check(this.app.metadataCache.getFileCache(source)?.frontmatter || {});
		if (vault.getAbstractFileByPath(folder) || await vault.adapter.exists(folder))
			throw Error('同じ名前のフォルダまたはファイルがあります。別の名前を入力してください。');
		const body = [
			'---', 'created: ' + this.getLocalDate(), 'mandala_role: root',
			'mandala_title: ' + JSON.stringify(name), 'mandala_theme: inherit',
			'mandala_color_mode: inherit', 'mandala_folder: .', 'mandala_show_list: false', 'categories:', '  - "[[Mandala]]"',
			...(site ? ['publish: false'] : []), '---', ''
		].join('\n');
		const dir = await vault.createFolder(folder);
		let target;
		try {
			target = await vault.create(folder + '/index.md', body);
			await fileManager.processFrontMatter(source, fm => {
				check(fm);
				this.ensureIndependentRole(fm);
				fm[key] = this.getMandalaLink(target);
				fm[key+'_type'] = 'reference';
				this.setCellText(fm, key, name, summary);
			});
		} catch (error) {
			// Never remove an existing folder or user edits during cleanup.
			if (target && target.parent === dir && await vault.read(target) === body)
				await vault.delete(target);
			if (!dir.children.length && vault.getAbstractFileByPath(folder) === dir)
				await vault.delete(dir);
			throw error;
		}
		await Promise.all([
			this.waitForFileMetadata(source, fm => fm[key] === this.getMandalaLink(target)),
			this.waitForFileMetadata(target, fm => fm.mandala_title === name),
		]);
		return target;
	}

	async followMandalaMoves(batch) {
		if (this.movesStopped) return;
		const {vault, metadataCache, fileManager, workspace} = this.app;
		const paths = new Map();
		const collect = (old, entry) => {
			if (entry instanceof TFolder) {
				for (const child of entry.children) collect(old + '/' + child.name.normalize('NFC'), child);
			}
			if (old !== entry.path && vault.getAbstractFileByPath(entry.path) === entry) paths.set(old, entry);
		};
		for (const [old, entry] of batch) collect(old, entry);
		if (!paths.size) return;
		const moved = path => {
			if (!path) return path;
			const entry = paths.get(path.normalize('NFC'));
			return entry && vault.getAbstractFileByPath(entry.path) === entry ? entry.path : path;
		};

		// Keep open grids and their back paths on the same notes.
		let refresh = false;
		this.explorerRootPath = moved(this.explorerRootPath);
		for (const type of [VIEW_TYPE, EXPLORER_VIEW_TYPE]) {
			for (const {view} of workspace.getLeavesOfType(type)) {
				for (const key of ['sourcePath','rootPath']) {
					if (view[key] && moved(view[key]) !== view[key]) {
						view[key] = moved(view[key]);
						refresh = true;
					}
				}
				if (Array.isArray(view.track)) {
					const track = view.track.map(moved);
					if (track.some((path,i) => path !== view.track[i])) refresh = true;
					view.track = track;
				}
				for (const key of ['outlineExpandedPaths','outlineKnownRoots']) {
					if (view[key]) view[key] = new Set([...view[key]].map(moved));
				}
			}
		}

		const prefix = this.sitePrefix();
		const update = (file, fm) => {
			const changes = {};
			if (!fm) return changes;
			for (const [key, value] of Object.entries(fm)) {
				if (typeof value !== 'string' || !value) continue;
				if (key === 'mandala_folder' && value !== '.') {
					const base = this.isSiteNote(file) ? prefix : '';
					const next = moved(base + value);
					if (next === base + value || !next.startsWith(base)) continue;
					const relative = next.slice(base.length);
					if (this.resolveChildFolder(file, relative) === next) changes[key] = relative;
					continue;
				}
				const note = /^mandala_(parent|[1-8])$/.test(key);
				if (!note && !/^mandala_(background|[0-8])_image$/.test(key)) continue;
				const link = /^\[\[([^\]#|]+)([^\]]*)\]\]$/.exec(value);
				if (note && !link) continue;
				const raw = link ? link[1] : value;
				const omitExt = note && !/\.md$/i.test(raw);
				const path = omitExt ? raw + '.md' : raw;
				const next = moved(path);
				if (next === path) continue;
				const label = omitExt ? next.slice(0,-3) : next;
				changes[key] = link ? '[[' + label + link[2] + ']]' : label;
			}
			return changes;
		};

		let count = 0;
		const failed = [];
		const targets = new Set(paths.values());
		for (const file of vault.getMarkdownFiles()) {
			if (this.movesStopped) return;
			try {
				const cached = metadataCache.getFileCache(file)?.frontmatter;
				if (!targets.has(file) && !Object.keys(update(file,cached)).length) continue;
				// A moved file may lack cached metadata. Check the current YAML before writing.
				const info = getFrontMatterInfo(await vault.cachedRead(file));
				if (!info.exists || !/^mandala_/m.test(info.frontmatter) ||
					!Object.keys(update(file,parseYaml(info.frontmatter))).length) continue;
				await fileManager.processFrontMatter(file, fm => {
					// Recheck current fields, since Obsidian may already have updated some links.
					const changes = update(file, fm);
					Object.assign(fm, changes);
					count += Object.keys(changes).length;
				});
			} catch (error) {
				console.error('Mandala Engine link update', file.path, error);
				failed.push(file.path);
			}
		}
		if (count) new Notice('マンダラの移動先を反映しました（' + count + '件）');
		if (failed.length) new Notice('リンクの確認が必要です（' + failed.length + '件）' + failed[0]);
		if (refresh) workspace.requestSaveLayout();
		if (refresh || count) await this.refreshViews();
	}

	async publishTree(root) {
		const plan = [], seen = new Set();
		const {vault} = this.app;
		const visit = async (file, parent) => {
			if (!this.isSiteNote(file) || file.extension !== 'md' || seen.has(file.path))
				throw Error('公開範囲、重複または循環を確認してください。' + (file?.path || ''));
			const path = file.path;
			seen.add(path);
			const before = await vault.read(file);
			const {frontmatter, exists} = getFrontMatterInfo(before);
			const meta = exists && parseYaml(frontmatter);
			const link = f => '[[' + f.path.slice(0,-3).normalize('NFC') + ']]';
			if (!meta || meta.mandala_role !== (parent ? 'child' : 'root') ||
				(parent ? String(meta.mandala_parent).normalize('NFC') !== link(parent) : meta.mandala_parent) ||
				('publish' in meta && typeof meta.publish !== 'boolean'))
				throw Error('親子関係または公開設定を確認してください。' + path);
			plan.push({file,path,before,flag:meta.publish});
			for (let i=1; i<=8; i++) {
				const k = 'mandala_' + i;
				if (meta[k+'_type'] !== 'child') continue;
				const value = String(meta[k] || '').normalize('NFC');
				const child = vault.getAbstractFileByPath(this.cleanLink(value) + '.md');
				if (!(child instanceof TFile) || value !== link(child))
					throw Error('子ノートが見つかりません。' + path + ' / ' + k);
				await visit(child, file);
			}
		};
		await visit(root, null);
		return plan;
	}

	async applyPublishTree(root, plan, flag) {
		const fresh = await this.publishTree(root);
		const stale = '対象が変わりました。設定画面を開き直してください。';
		if (plan.length !== fresh.length || fresh.some((item,i) => item.path !== plan[i].path || item.before !== plan[i].before))
			throw Error(stale);
		const changed = [];
		try {
			for (const item of fresh) {
				if (item.flag === flag) continue;
				const {file,path,before} = item;
				await this.app.vault.process(file, text => {
					if (file.path !== path || text !== before) throw Error(stale);
					const info = getFrontMatterInfo(text);
					const key = /^publish:[ \t]*(?:true|false)[ \t]*(?=#|\r?$)/gm;
					const lines = info.frontmatter;
					const updated = item.flag === undefined
						? 'publish: ' + flag + (text.includes('\r\n') ? '\r\n' : '\n') + lines
						: lines.replace(key, match => match.replace(/true|false/i, String(flag)));
					if (parseYaml(updated).publish !== flag || (item.flag !== undefined && (lines.match(key)||[]).length !== 1))
						throw Error('publish の書式を確認してください。' + path);
					const start = text.indexOf(lines);
					if (start < 0) throw Error(stale);
					item.after = text.slice(0,start) + updated + text.slice(start + lines.length);
					return item.after;
				});
				changed.push(item);
			}
		} catch (error) {
			const failed = [];
			for (const item of changed.reverse()) {
				try {
					await this.app.vault.process(item.file, text => {
						if (text !== item.after) throw Error(stale);
						return item.before;
					});
				} catch { failed.push(item.path); }
			}
			throw Error(error.message + (failed.length ? ' 復元できなかったノート：' + failed.join('、') : ' 変更は取り消しました。'));
		}
	}

	folderSetting(root) {
		return this.app.metadataCache.getFileCache(root)?.frontmatter?.mandala_folder;
	}

	resolveChildFolder(root, value) {
		const site = this.isSiteNote(root);
		const prefix = site ? this.sitePrefix() : '';
		if (value === undefined) value = MANDALA_FOLDER;
		if (value === '.') {
			const parent = root.path.split('/').slice(0,-1).join('/');
			if (parent === prefix.slice(0,-1)) return parent;
			value = parent.slice(prefix.length);
		}
		const invalid = '保存先はフォルダ名を / で区切って指定してください。';
		if (typeof value !== 'string' || !value || /[\\:*?"<>|#%[\]^\x00-\x1f]/.test(value) ||
			value.split('/').some(p => !p || p.trim() !== p || p.startsWith('.') || p.endsWith('.') ||
				p === '~' || (site && /^(private|templates|node_modules)$/i.test(p)))) throw new Error(invalid);
		const path = prefix + value;
		const fold = s => s.normalize('NFC').toLowerCase();
		const publicPath = fold(this.sitePrefix());
		if (!site && publicPath && fold(path + '/').startsWith(publicPath)) {
			throw new Error('個人用の保存先に公開フォルダは選べません。');
		}
		return path;
	}

	async setChildFolder(root, value) {
		if (this.getMandalaRole(root) !== 'root') throw new Error('ルートで設定してください。');
		const path = this.resolveChildFolder(root, value);
		if (value !== undefined) await this.ensureMandalaFolder(path);
		await this.app.fileManager.processFrontMatter(root, fm => {
			if (value === undefined) delete fm.mandala_folder;
			else {
				this.ensureIndependentRole(fm);
				fm.mandala_folder = value;
			}
		});
		if (!await this.waitForFileMetadata(root, fm => fm.mandala_folder === value)) {
			throw new Error('設定の反映を待っています。保存先を確認してから子ノートを作成してください。');
		}
		await this.refreshViews();
	}

	mandalaFolderFor(sourceFile) {
		const root = this.getMandalaRootFile(sourceFile);
		if (this.getMandalaRole(root) !== 'root' || this.isSiteNote(root) !== this.isSiteNote(sourceFile)) {
			throw new Error('保存先を決められません。親ノートのリンクと公開範囲を確認してください。');
		}
		return this.resolveChildFolder(root, this.folderSetting(root));
	}

	isInMandalaFolder(file) {
		if (!(file instanceof TFile)) return false;
		const parent = file.path.split('/').slice(0,-1).join('/');
		try {
			return parent === this.resolveChildFolder(file, undefined) || parent === this.mandalaFolderFor(file);
		}
		catch { return false; }
	}

	async ensureMandalaFolder(folderPath) {
		let folder = this.app.vault.getRoot();
		if (!folderPath) return folder;
		let path = '';
		for (const part of folderPath.split('/')) {
			path = path ? path + '/' + part : part;
			const existing = this.app.vault.getAbstractFileByPath(path);
			if (existing && !(existing instanceof TFolder)) throw new Error('同名のファイルがあります。' + path);
			folder = existing || await this.app.vault.createFolder(path);
		}
		return folder;
	}

	getAvailableMandalaPath( file, title, date = '', folderPath = MANDALA_FOLDER ) {
		const titlePart = this.getSafeFilePart( title, 100 );
		const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test( String( date || '' ) )
			? String( date )
			: '';
		const base = cleanDate ? `${ titlePart } ${ cleanDate }` : titlePart;
		const prefix = folderPath ? folderPath + '/' : '';
		let path = `${ prefix }${ base }.md`;
		let suffix = 2;
		while ( path !== file?.path && this.app.vault.getAbstractFileByPath( path ) ) {
			path = `${ prefix }${ base } ${ suffix }.md`;
			suffix += 1;
		}
		return path;
	}

	getAvailableFilePath( file, title, folderPath = '' ) {
		const base = this.getSafeFilePart( title, 100 );
		const prefix = folderPath ? `${ folderPath }/` : '';
		let path = `${ prefix }${ base }.md`;
		let suffix = 2;
		while ( path !== file?.path && this.app.vault.getAbstractFileByPath( path ) ) {
			path = `${ prefix }${ base } ${ suffix }.md`;
			suffix += 1;
		}
		return path;
	}

	getMandalaLink( file ) {
		return file instanceof TFile
			? `[[${ file.path.replace( /\.md$/i, '' ) }]]`
			: '';
	}

	async renameMandalaFileToTitle( file, title ) {
		if ( ! ( file instanceof TFile ) ) {
			return file;
		}
		// Keep the paths of published articles and child notes stable on title edits.
		if ( this.isSiteNote( file ) ) {
			return file;
		}

		const oldPath = file.path;
		const datedName = file.basename.match(
			/\s(\d{4}-\d{2}-\d{2})(?: \d+)?$/
		);
		const newPath = this.getAvailableMandalaPath(
			file,
			title,
			datedName ? datedName[ 1 ] : '',
			file.path.split('/').slice(0,-1).join('/')
		);
		if ( newPath !== oldPath ) {
			await this.app.fileManager.renameFile( file, newPath );
			this.metadataCheckedPaths.delete( oldPath );
			this.metadataCheckedPaths.add( file.path );
			this.updateViewPaths( oldPath, file.path );
		}
		return file;
	}

	async renameRootFileToTitle( file, title, moveToVaultRoot = false ) {
		if ( ! ( file instanceof TFile ) ) {
			return file;
		}
		const oldPath = file.path;
		if ( this.isSiteNote( file ) ) {
			return file;
		}
		const isAlreadyAtVaultRoot = file.parent === this.app.vault.getRoot();
		const folderPath = moveToVaultRoot || isAlreadyAtVaultRoot
			? ''
			: ( file.parent?.path || '' );
		const newPath = this.getAvailableFilePath( file, title, folderPath );
		if ( newPath !== oldPath ) {
			await this.app.fileManager.renameFile( file, newPath );
			this.metadataCheckedPaths.delete( oldPath );
			this.metadataCheckedPaths.add( file.path );
			this.updateViewPaths( oldPath, file.path );
		}
		return file;
	}

	async clearCell( sourceFile, position ) {
		await this.app.fileManager.processFrontMatter( sourceFile, ( frontmatter ) => {
			delete frontmatter[ `mandala_${ position }` ];
			delete frontmatter[ `mandala_${ position }_type` ];
			writePhoto(frontmatter, 'mandala_'+position, '', null);
			this.setCellText(frontmatter, 'mandala_'+position);
		} );
		new Notice( 'Connection cleared.' );
		await this.refreshViews();
	}

	isSharedMandalaFile( file ) {
		return file instanceof TFile
			&& this.isMandalaStructureFile( file )
			&& this.getCellReferencesToPaths( [ file.path ] ).length > 1;
	}

	async clearSharedCell( sourceFile, position, linkedFile, connectionType ) {
		await this.app.fileManager.processFrontMatter( sourceFile, ( frontmatter ) => {
			delete frontmatter[ `mandala_${ position }` ];
			delete frontmatter[ `mandala_${ position }_type` ];
			writePhoto(frontmatter, 'mandala_'+position, '', null);
			this.setCellText(frontmatter, 'mandala_'+position);
		} );
		if ( connectionType === 'child' && linkedFile instanceof TFile ) {
			await this.app.fileManager.processFrontMatter( linkedFile, ( frontmatter ) => {
				delete frontmatter.mandala_parent;
			} );
		}
		new Notice( 'このセルの共有をクリアしました。' );
		await this.refreshViews();
	}

	isTrashableMandalaFile( file ) {
		if ( ! ( file instanceof TFile ) || file.extension !== 'md' ) {
			return false;
		}
		if ( file.basename.startsWith( 'mandala_' ) ) {
			return true;
		}
		const cache = this.app.metadataCache.getFileCache( file );
		const frontmatter = cache && cache.frontmatter ? cache.frontmatter : {};
		return this.isInMandalaFolder( file )
			&& String( frontmatter.mandala_role || '' ).trim().toLowerCase() === 'child';
	}

	getMandalaBranchDeletePlan( branchFile ) {
		if ( ! this.isTrashableMandalaFile( branchFile ) ) {
			return [];
		}

		const visited = new Set();
		const deletePlan = [];
		const visit = ( file ) => {
			if ( ! this.isTrashableMandalaFile( file ) || visited.has( file.path ) ) {
				return;
			}
			visited.add( file.path );

			const cache = this.app.metadataCache.getFileCache( file );
			const frontmatter = cache && cache.frontmatter ? cache.frontmatter : {};
			for ( let position = 1; position <= 8; position += 1 ) {
				const link = this.cleanLink( frontmatter[ `mandala_${ position }` ] || '' );
				if ( ! link ) {
					continue;
				}
				const linkedFile = this.app.metadataCache.getFirstLinkpathDest(
					link,
					file.path
				);
				if ( ! ( linkedFile instanceof TFile ) ) {
					continue;
				}
				const connectionType = this.getCellConnectionType(
					frontmatter,
					position,
					linkedFile
				);
				if ( connectionType === 'child' && this.isTrashableMandalaFile( linkedFile ) ) {
					visit( linkedFile );
				}
			}

			// Children are added first so a branch is removed from its leaves upward.
			deletePlan.push( file.path );
		};

		visit( branchFile );
		return deletePlan;
	}

	getCellReferencesToPaths( paths ) {
		const targetPaths = new Set( Array.isArray( paths ) ? paths : [] );
		const references = [];
		for ( const sourceFile of this.app.vault.getMarkdownFiles() ) {
			const cache = this.app.metadataCache.getFileCache( sourceFile );
			const frontmatter = cache && cache.frontmatter ? cache.frontmatter : {};
			for ( let position = 1; position <= 8; position += 1 ) {
				const link = this.cleanLink( frontmatter[ `mandala_${ position }` ] || '' );
				if ( ! link ) {
					continue;
				}
				const linkedFile = this.app.metadataCache.getFirstLinkpathDest(
					link,
					sourceFile.path
				);
				if ( linkedFile instanceof TFile && targetPaths.has( linkedFile.path ) ) {
					references.push( { sourceFile, position } );
				}
			}
		}
		return references;
	}

	async deleteSharedMandalaFiles( paths ) {
		const deletePlan = Array.isArray( paths ) ? paths : [];
		const references = this.getCellReferencesToPaths( deletePlan );
		try {
			for ( const { sourceFile, position } of references ) {
				await this.app.fileManager.processFrontMatter( sourceFile, ( frontmatter ) => {
					delete frontmatter[ `mandala_${ position }` ];
					delete frontmatter[ `mandala_${ position }_type` ];
			writePhoto(frontmatter, 'mandala_'+position, '', null);
			this.setCellText(frontmatter, 'mandala_'+position);
				} );
			}
			return await this.trashMandalaBranch( deletePlan );
		} catch ( error ) {
			console.error( 'Mandala Engine shared delete failed:', error );
			new Notice( '共有セルをすべて削除できませんでした。' );
			await this.refreshViews();
			return false;
		}
	}

	async trashMandalaBranch( deletePlan ) {
		const paths = Array.isArray( deletePlan ) ? deletePlan : [];
		let removedCount = 0;
		try {
			for ( const path of paths ) {
				const file = this.app.vault.getAbstractFileByPath( path );
				if ( ! ( file instanceof TFile ) ) {
					continue;
				}
				await this.app.fileManager.trashFile( file );
				this.metadataCheckedPaths.delete( path );
				removedCount += 1;
			}
			new Notice( `Mandalaファイル${ removedCount }件をゴミ箱へ移動しました。` );
			await this.refreshViews();
			return true;
		} catch ( error ) {
			console.error( 'Mandala Engine branch trash failed:', error );
			new Notice( `${ removedCount }件を移動した後、処理を完了できませんでした。` );
			await this.refreshViews();
			return false;
		}
	}

	async trashLinkedFile( file ) {
		const currentFile = this.app.vault.getAbstractFileByPath( file.path );
		if ( ! ( currentFile instanceof TFile ) ) {
			new Notice( 'ファイルは既に存在しません。' );
			return true;
		}

		try {
			await this.app.fileManager.trashFile( currentFile );
			this.metadataCheckedPaths.delete( file.path );
			new Notice( `${ file.basename }をゴミ箱へ移動しました。` );
			await this.refreshViews();
			return true;
		} catch ( error ) {
			console.error( 'Mandala Engine trash failed:', error );
			new Notice( 'ファイルをゴミ箱へ移動できませんでした。' );
			return false;
		}
	}

	async swapCells( sourceFile, fromPosition, toPosition, targetWasLinked ) {
		const sourceSnapshot = this.getCellSnapshot( sourceFile, fromPosition );
		const targetSnapshot = this.getCellSnapshot( sourceFile, toPosition );
		await this.app.fileManager.processFrontMatter( sourceFile, ( frontmatter ) => {
			this.ensureIndependentRole( frontmatter );
			const fromProperty = `mandala_${ fromPosition }`;
			const toProperty = `mandala_${ toPosition }`;
			const fromTypeProperty = `${ fromProperty }_type`;
			const toTypeProperty = `${ toProperty }_type`;
			const { [fromProperty+'_title']: title, [fromProperty+'_summary']: summary } = frontmatter;
			this.setCellText(frontmatter, fromProperty, frontmatter[toProperty+'_title'], frontmatter[toProperty+'_summary']);
			this.setCellText(frontmatter, toProperty, title, summary);
			for (const suffix of ['_image','_full','_hidden']) {
				const a = fromProperty+suffix, b = toProperty+suffix;
				const old = frontmatter[a];
				if (b in frontmatter) frontmatter[a]=frontmatter[b]; else delete frontmatter[a];
				if (old !== undefined) frontmatter[b]=old; else delete frontmatter[b];
			}
			const fromValue = frontmatter[ fromProperty ];
			const toValue = frontmatter[ toProperty ];
			const fromType = frontmatter[ fromTypeProperty ];
			const toType = frontmatter[ toTypeProperty ];

			if ( toValue ) {
				frontmatter[ fromProperty ] = toValue;
			} else {
				delete frontmatter[ fromProperty ];
			}

			if ( fromValue ) {
				frontmatter[ toProperty ] = fromValue;
			} else {
				delete frontmatter[ toProperty ];
			}

			if ( toValue && toType ) {
				frontmatter[ fromTypeProperty ] = toType;
			} else {
				delete frontmatter[ fromTypeProperty ];
			}

			if ( fromValue && fromType ) {
				frontmatter[ toTypeProperty ] = fromType;
			} else {
				delete frontmatter[ toTypeProperty ];
			}
		} );

		this.recordCellOperation( {
			sourcePath: sourceFile.path,
			fromPosition,
			sourceSnapshot,
			targetPath: sourceFile.path,
			toPosition,
			targetSnapshot,
		} );
		new Notice( targetWasLinked ? 'Cells swapped.' : 'Cell moved.' );
		await this.refreshViews();
	}

	getCellSnapshot( file, position ) {
		const cache = this.app.metadataCache.getFileCache( file );
		const frontmatter = cache && cache.frontmatter ? cache.frontmatter : {};
		const property = `mandala_${ position }`;
		const value = frontmatter[ property ] || '';
		const image = frontmatter[property+'_image'];
		const scope = typeof frontmatter[property+'_full'] === 'boolean' || frontmatter[property+'_hidden']
			? {full:!!frontmatter[property+'_full'], hidden:!!frontmatter[property+'_hidden']} : undefined;
		if ( ! value ) {
			return { value: '', type: '', image, scope };
		}
		const linkedFile = this.app.metadataCache.getFirstLinkpathDest(
			this.cleanLink( value ),
			file.path
		);
		return {
			value, image, scope,
			title: frontmatter[property+'_title'],
			summary: frontmatter[property+'_summary'],
			type: frontmatter[ `${ property }_type` ]
				|| this.getCellConnectionType( frontmatter, position, linkedFile ),
		};
	}

	async applyCellSnapshot( file, position, snapshot ) {
		await this.app.fileManager.processFrontMatter( file, ( frontmatter ) => {
			const property = `mandala_${ position }`;
			const typeProperty = `${ property }_type`;
			if ( snapshot.image || snapshot.value ) this.ensureIndependentRole( frontmatter );
			if (snapshot.value && snapshot.type !== 'child')
				this.setCellText(frontmatter, property, snapshot.title, snapshot.summary);
			else this.setCellText(frontmatter, property);
			if (snapshot.image) {
				if (this.isSiteNote(file) !== (!!this.sitePrefix() && snapshot.image.startsWith(this.sitePrefix()))) throw Error('画像は公開範囲を越えて移動できません');
			}
			writePhoto(frontmatter,property,snapshot.image || '',snapshot.scope);
			if ( snapshot.value ) {
				frontmatter[ property ] = snapshot.value;
				frontmatter[ typeProperty ] = snapshot.type || 'reference';
			} else {
				delete frontmatter[ property ];
				delete frontmatter[ typeProperty ];
			}
		} );
	}

	async shareCell( sourceFile, fromPosition, targetFile, toPosition ) {
		const sourceSnapshot = this.getCellSnapshot( sourceFile, fromPosition );
		const targetSnapshot = this.getCellSnapshot( targetFile, toPosition );
		if ( ! sourceSnapshot.value ) {
			new Notice( '共有元のセルが空になっています。' );
			return false;
		}
		if ( targetSnapshot.value || targetSnapshot.image ) {
			new Notice( '共有先には空のセルを選んでください。' );
			return false;
		}
		const sharedFile = this.app.metadataCache.getFirstLinkpathDest(
			this.cleanLink( sourceSnapshot.value ),
			sourceFile.path
		);
		if ( ! ( sharedFile instanceof TFile ) ) {
			new Notice( '共有するMDノートが見つかりません。' );
			return false;
		}

		await this.applyCellSnapshot( targetFile, toPosition, {
			value: this.getMandalaLink( sharedFile ),
			title: sourceSnapshot.title ?? this.getMandalaTitle(sharedFile),
			summary: sourceSnapshot.summary ?? String(this.app.metadataCache.getFileCache(sharedFile)?.frontmatter?.mandala_summary || ''),
			type: 'reference',
		} );
		this.recordCellOperation( {
			kind: 'share',
			sourcePath: sourceFile.path,
			fromPosition,
			sourceSnapshot,
			targetPath: targetFile.path,
			toPosition,
			targetSnapshot,
		} );
		new Notice( 'セルを共有しました。' );
		await this.refreshViews();
		return true;
	}

	recordCellOperation( operation ) {
		this.cellOperationHistory.push( operation );
		if ( this.cellOperationHistory.length > 20 ) {
			this.cellOperationHistory.shift();
		}
	}

	async undoLastCellOperation() {
		const operation = this.cellOperationHistory.pop();
		if ( ! operation ) {
			new Notice( '取り消せるセル移動はありません。' );
			return false;
		}
		const sourceFile = this.app.vault.getAbstractFileByPath( operation.sourcePath );
		const targetFile = this.app.vault.getAbstractFileByPath( operation.targetPath );
		if ( ! ( sourceFile instanceof TFile ) || ! ( targetFile instanceof TFile ) ) {
			this.cellOperationHistory.push( operation );
			new Notice( '取り消し対象のMandalaが見つかりません。' );
			return false;
		}

		const currentSource = this.getCellSnapshot( sourceFile, operation.fromPosition );
		const currentTarget = this.getCellSnapshot( targetFile, operation.toPosition );
		try {
			await this.applyCellSnapshot(
				sourceFile,
				operation.fromPosition,
				operation.sourceSnapshot
			);
			await this.applyCellSnapshot(
				targetFile,
				operation.toPosition,
				operation.targetSnapshot
			);
			if ( operation.kind !== 'share' ) {
				await this.updateMovedChildParent(
					operation.sourceSnapshot,
					targetFile,
					sourceFile
				);
				await this.updateMovedChildParent(
					operation.targetSnapshot,
					sourceFile,
					targetFile
				);
			}
		} catch ( error ) {
			console.error( 'Mandala Engine undo cell operation failed:', error );
			try {
				await this.applyCellSnapshot( sourceFile, operation.fromPosition, currentSource );
				await this.applyCellSnapshot( targetFile, operation.toPosition, currentTarget );
			} catch ( rollbackError ) {
				console.error( 'Mandala Engine undo rollback failed:', rollbackError );
			}
			this.cellOperationHistory.push( operation );
			new Notice( 'セル移動を取り消せませんでした。' );
			await this.refreshViews();
			return false;
		}

		new Notice( '直前のセル移動／交換を取り消しました。' );
		await this.refreshViews();
		return true;
	}

	async updateMovedChildParent( snapshot, oldParentFile, newParentFile ) {
		if ( snapshot.type !== 'child' || ! snapshot.value ) {
			return;
		}
		const linkedFile = this.app.metadataCache.getFirstLinkpathDest(
			this.cleanLink( snapshot.value ),
			oldParentFile.path
		);
		if ( ! ( linkedFile instanceof TFile ) ) {
			return;
		}
		await this.app.fileManager.processFrontMatter( linkedFile, ( frontmatter ) => {
			const role = String( frontmatter.mandala_role || '' ).trim().toLowerCase();
			if ( role === 'root' ) {
				return;
			}
			frontmatter.mandala_role = 'child';
			frontmatter.mandala_parent = this.getMandalaLink(newParentFile);
		} );
	}

	async transferCellAcrossMandalas( sourceFile, fromPosition, targetFile, toPosition ) {
		const sourceSnapshot = this.getCellSnapshot( sourceFile, fromPosition );
		const targetSnapshot = this.getCellSnapshot( targetFile, toPosition );
		if ( ! sourceSnapshot.value && !sourceSnapshot.image ) {
			new Notice( '移動元のセルが空になっています。' );
			return;
		}

		try {
			await this.applyCellSnapshot( sourceFile, fromPosition, targetSnapshot );
			await this.applyCellSnapshot( targetFile, toPosition, sourceSnapshot );
			await this.updateMovedChildParent( sourceSnapshot, sourceFile, targetFile );
			await this.updateMovedChildParent( targetSnapshot, targetFile, sourceFile );
		} catch ( error ) {
			console.error( 'Mandala Engine cross-page cell transfer failed:', error );
			try {
				await this.applyCellSnapshot( sourceFile, fromPosition, sourceSnapshot );
				await this.applyCellSnapshot( targetFile, toPosition, targetSnapshot );
			} catch ( rollbackError ) {
				console.error( 'Mandala Engine cross-page rollback failed:', rollbackError );
			}
			new Notice( 'ページ間のセル移動を完了できませんでした。元の配置へ戻しました。' );
			await this.refreshViews();
			return;
		}

		this.recordCellOperation( {
			sourcePath: sourceFile.path,
			fromPosition,
			sourceSnapshot,
			targetPath: targetFile.path,
			toPosition,
			targetSnapshot,
		} );
		new Notice( targetSnapshot.value ? 'ページをまたいでセルを交換しました。' : 'ページをまたいでセルを移動しました。' );
		await this.refreshViews();
	}

	async saveRootCell( file, title, summary, photo, full ) {
		const cleanTitle = String( title || '' ).trim();
		if ( ! cleanTitle ) {
			new Notice( 'タイトルを入力してください。' );
			return false;
		}

		await this.app.fileManager.processFrontMatter( file, ( frontmatter ) => {
			frontmatter.mandala_role = 'root';
			delete frontmatter.mandala_parent;
			if ( ! frontmatter.mandala_theme ) {
				frontmatter.mandala_theme = 'inherit';
			}
			frontmatter.mandala_title = cleanTitle;
			if (photo !== undefined) {
				if (photo) frontmatter.mandala_0_image = photo;
				else delete frontmatter.mandala_0_image;
				if (photo && full) frontmatter.mandala_0_full = true;
				else frontmatter.mandala_0_full = false;
			}
			if ( summary ) {
				frontmatter.mandala_summary = summary;
			} else {
				delete frontmatter.mandala_summary;
			}
			if ( ! frontmatter.created ) {
				frontmatter.created = this.getLocalDate();
			}
			if ( ! frontmatter.mandala_color_mode ) {
				frontmatter.mandala_color_mode = 'inherit';
			}
			if ( ! this.hasMandalaCategory( frontmatter.categories ) ) {
				const categories = Array.isArray( frontmatter.categories )
					? frontmatter.categories
					: frontmatter.categories
						? [ frontmatter.categories ]
						: [];
				categories.push( '[[Mandala]]' );
				frontmatter.categories = categories;
			}
		} );

		this.metadataCheckedPaths.add( file.path );
		new Notice( `Mandala title changed to ${ cleanTitle }.` );
		await this.refreshViews();
		return true;
	}

	async saveCenterCell( file, title, summary, photo, full ) {
		const cache = this.app.metadataCache.getFileCache( file );
		const frontmatter = cache && cache.frontmatter ? cache.frontmatter : {};
		const role = this.getMandalaRoleFromFrontmatter( frontmatter, file );
		if ( role === 'root' ) {
			return this.saveRootCell( file, title, summary, photo, full );
		}

		const cleanTitle = String( title || '' ).trim();
		if ( ! cleanTitle ) {
			new Notice( 'タイトルを入力してください。' );
			return false;
		}

		await this.app.fileManager.processFrontMatter( file, ( currentFrontmatter ) => {
			currentFrontmatter.mandala_title = cleanTitle;
			if (photo !== undefined) {
				if (photo) currentFrontmatter.mandala_0_image = photo;
				else delete currentFrontmatter.mandala_0_image;
				currentFrontmatter.mandala_0_full = !!photo && !!full;
			}
			if ( summary ) {
				currentFrontmatter.mandala_summary = summary;
			} else {
				delete currentFrontmatter.mandala_summary;
			}
			if ( ! currentFrontmatter.created ) {
				currentFrontmatter.created = this.getLocalDate();
			}
			if ( ! currentFrontmatter.mandala_color_mode ) {
				currentFrontmatter.mandala_color_mode = 'inherit';
			}
			if ( ! this.hasMandalaCategory( currentFrontmatter.categories ) ) {
				const categories = Array.isArray( currentFrontmatter.categories )
					? currentFrontmatter.categories
					: currentFrontmatter.categories
						? [ currentFrontmatter.categories ]
						: [];
				categories.push( '[[Mandala]]' );
				currentFrontmatter.categories = categories;
			}
		} );
		this.metadataCheckedPaths.add( file.path );
		new Notice( `Mandala title changed to ${ cleanTitle }.` );
		await this.refreshViews();
		return true;
	}

	updateViewPaths( oldPath, newPath ) {
		for ( const leaf of this.app.workspace.getLeavesOfType( VIEW_TYPE ) ) {
			const view = leaf.view;
			if ( ! view ) {
				continue;
			}
			if ( view.sourcePath === oldPath ) {
				view.sourcePath = newPath;
			}
			if ( Array.isArray( view.track ) ) {
				view.track = view.track.map(
					( path ) => path === oldPath ? newPath : path
				);
			}
		}
		this.app.workspace.requestSaveLayout();
	}

	async saveCell( sourceFile, position, noteName, title, summary, connectionType = '', photo = undefined, scope = undefined, titleEdited = false, summaryEdited = false ) {
		const cleanName = this.cleanLink( noteName );
		const cleanTitle = String( title || '' ).trim();
		if ( ! cleanTitle ) {
			new Notice( 'タイトルを入力してください。' );
			return false;
		}

		let linkedFile = cleanName
			? this.app.metadataCache.getFirstLinkpathDest( cleanName, sourceFile.path )
			: null;
		const requestedType = String( connectionType || '' ).trim().toLowerCase();
		let resolvedConnectionType = [ 'child', 'reference' ].includes( requestedType )
			? requestedType
			: '';
		if ( linkedFile && this.isSiteNote( sourceFile ) && ! this.isSiteNote( linkedFile ) ) {
			new Notice( '公開フォルダ外のノートです。公開用フォルダ内のノートを選択してください。' );
			return false;
		}
		if ( ! linkedFile && (cleanName || requestedType === 'reference') ) {
			new Notice('リンク先が見つかりません。');
			return false;
		}
		if ( ! linkedFile ) {
			resolvedConnectionType = 'child';
			let folder;
			try {
				folder = this.mandalaFolderFor(sourceFile);
				await this.ensureMandalaFolder(folder);
			} catch (error) {
				new Notice('子ノートを作成できません。' + error.message);
				return false;
			}
			const createdDate = this.getLocalDate();
			const newPath = this.getAvailableMandalaPath(
				null,
				cleanTitle,
				createdDate,
				folder
			);
			const body = [
				'---',
				`mandala_title: ${ JSON.stringify( cleanTitle ) }`,
				`created: ${ createdDate }`,
				'mandala_role: child',
				...( this.isSiteNote( sourceFile ) ? [ 'publish: false' ] : [] ),
				`mandala_parent: ${ JSON.stringify( this.getMandalaLink( sourceFile ) ) }`,
				`mandala_summary: ${ JSON.stringify( summary || '' ) }`,
				'mandala_color_mode: inherit',
				'categories:',
				'  - "[[Mandala]]"',
				'---',
				'',
			].join( '\n' );
			linkedFile = await this.app.vault.create( newPath, body );
			this.metadataCheckedPaths.add( linkedFile.path );
		} else {
			if ( ! resolvedConnectionType ) {
				const sourceCache = this.app.metadataCache.getFileCache( sourceFile );
				const sourceFrontmatter = sourceCache && sourceCache.frontmatter
					? sourceCache.frontmatter
					: {};
				resolvedConnectionType = this.getCellConnectionType(
					sourceFrontmatter,
					position,
					linkedFile
				);
			}
			if ( resolvedConnectionType === 'reference' ) {
				const key = 'mandala_' + position;
				const link = this.getMandalaLink(linkedFile);
				const localSummary = String(summary ?? '');
				await this.app.fileManager.processFrontMatter(sourceFile, fm => {
					this.ensureIndependentRole(fm);
					fm[key] = link;
					fm[key+'_type'] = 'reference';
					this.setCellText(fm, key, cleanTitle, localSummary);
					if (photo !== undefined) {
						writePhoto(fm,key,photo,scope);
					}
				});
				// Only seed explicitly edited fields. Recheck the file in case the cache is stale.
				const seedSummary = summaryEdited && localSummary.trim() !== '';
				if ((titleEdited || seedSummary) && linkedFile !== sourceFile && linkedFile.extension === 'md') {
					const missing = value => String(value ?? '').trim() === '';
					const ready = fm => (!titleEdited || !missing(fm?.mandala_title))
						&& (!seedSummary || !missing(fm?.mandala_summary));
					if (!ready(this.app.metadataCache.getFileCache(linkedFile)?.frontmatter)) {
						try {
							await this.app.fileManager.processFrontMatter(linkedFile, fm => {
								if (titleEdited && missing(fm.mandala_title)) fm.mandala_title = cleanTitle;
								if (seedSummary && missing(fm.mandala_summary)) fm.mandala_summary = localSummary;
							});
							await this.waitForFileMetadata(linkedFile, ready);
						} catch (error) {
							console.error(error);
							new Notice('セルは保存しましたが、参照先の初期設定に失敗しました。');
						}
					}
				}
				await this.waitForFileMetadata(sourceFile, fm => fm[key] === link &&
					fm[key+'_title'] === cleanTitle && fm[key+'_summary'] === localSummary);
				await this.refreshViews();
				return true;
			}
			await this.app.fileManager.processFrontMatter( linkedFile, ( frontmatter ) => {
				if ( resolvedConnectionType === 'child' ) {
					frontmatter.mandala_role = this.getMandalaRoleFromFrontmatter(
						frontmatter,
						linkedFile
					);
					if ( frontmatter.mandala_role === 'root' ) {
						delete frontmatter.mandala_parent;
					}
					if ( ! frontmatter.created ) {
						frontmatter.created = this.getLocalDate();
					}
					if ( ! frontmatter.mandala_color_mode ) {
						frontmatter.mandala_color_mode = 'inherit';
					}
				}
				frontmatter.mandala_title = cleanTitle;
				if ( summary ) {
					frontmatter.mandala_summary = summary;
				} else {
					delete frontmatter.mandala_summary;
				}
				if ( ! this.hasMandalaCategory( frontmatter.categories ) ) {
					const categories = Array.isArray( frontmatter.categories )
						? frontmatter.categories
						: frontmatter.categories
							? [ frontmatter.categories ]
							: [];
					categories.push( '[[Mandala]]' );
					frontmatter.categories = categories;
				}
			} );
			this.metadataCheckedPaths.add( linkedFile.path );
			if ( resolvedConnectionType === 'child' ) {
				await this.renameMandalaFileToTitle( linkedFile, cleanTitle );
			}
		}

		await this.app.fileManager.processFrontMatter( sourceFile, ( frontmatter ) => {
			const property = `mandala_${ position }`;
			const typeProperty = `${ property }_type`;
			this.ensureIndependentRole( frontmatter );
			this.setCellText(frontmatter, property);
			frontmatter[ property ] = this.getMandalaLink( linkedFile );
			if (photo !== undefined) {
				writePhoto(frontmatter,property,photo,scope);
			}
			frontmatter[ typeProperty ] = resolvedConnectionType
				|| this.getCellConnectionType( frontmatter, position, linkedFile );
		} );

		const expectedSummary = String( summary || '' );
		await this.waitForFileMetadata( linkedFile, ( frontmatter ) => (
			String( frontmatter.mandala_title || '' ).trim() === cleanTitle
			&& String( frontmatter.mandala_summary || '' ) === expectedSummary
		) );

		new Notice( `Connected to ${ cleanTitle }.` );
		await this.refreshViews();
		return true;
	}

	async refreshViews() {
		for ( const leaf of this.app.workspace.getLeavesOfType( VIEW_TYPE ) ) {
			if ( leaf.view && typeof leaf.view.render === 'function' ) {
				await leaf.view.render();
			}
		}
		for ( const leaf of this.app.workspace.getLeavesOfType( EXPLORER_VIEW_TYPE ) ) {
			if ( leaf.view && typeof leaf.view.render === 'function' ) {
				await leaf.view.render();
			}
		}
	}
};
