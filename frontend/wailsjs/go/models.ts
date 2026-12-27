export namespace main {
	
	export class Account {
	    plan: string;
	    expiresAt: string;
	    concurrency: number;
	    balance?: number;
	
	    static createFrom(source: any = {}) {
	        return new Account(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.plan = source["plan"];
	        this.expiresAt = source["expiresAt"];
	        this.concurrency = source["concurrency"];
	        this.balance = source["balance"];
	    }
	}
	export class Dependency {
	    id: string;
	    name: string;
	    installed: boolean;
	    version: string;
	
	    static createFrom(source: any = {}) {
	        return new Dependency(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.installed = source["installed"];
	        this.version = source["version"];
	    }
	}
	export class Identity {
	    kernel: string;
	    device: string;
	    os: string;
	    hardware: string;
	    hostScreen: boolean;
	    screen: string;
	    dpr: number;
	    gpu: string;
	    cores: number;
	    memory: number;
	    ua: string;
	    languages: string[];
	    model: string;
	    androidVersion: number;
	    real: boolean;
	    manufacturer?: string;
	    imei?: string;
	    mac?: string;
	    androidId?: string;
	
	    static createFrom(source: any = {}) {
	        return new Identity(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.kernel = source["kernel"];
	        this.device = source["device"];
	        this.os = source["os"];
	        this.hardware = source["hardware"];
	        this.hostScreen = source["hostScreen"];
	        this.screen = source["screen"];
	        this.dpr = source["dpr"];
	        this.gpu = source["gpu"];
	        this.cores = source["cores"];
	        this.memory = source["memory"];
	        this.ua = source["ua"];
	        this.languages = source["languages"];
	        this.model = source["model"];
	        this.androidVersion = source["androidVersion"];
	        this.real = source["real"];
	        this.manufacturer = source["manufacturer"];
	        this.imei = source["imei"];
	        this.mac = source["mac"];
	        this.androidId = source["androidId"];
	    }
	}
	export class Draft {
	    persona: Record<string, any>;
	    identity: Identity;
	
	    static createFrom(source: any = {}) {
	        return new Draft(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.persona = source["persona"];
	        this.identity = this.convertValues(source["identity"], Identity);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class Fingerprint {
	    device: string;
	    hardware: string;
	    screenScale: string;
	    kernel: string;
	    real: boolean;
	
	    static createFrom(source: any = {}) {
	        return new Fingerprint(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.device = source["device"];
	        this.hardware = source["hardware"];
	        this.screenScale = source["screenScale"];
	        this.kernel = source["kernel"];
	        this.real = source["real"];
	    }
	}
	
	export class Kernel {
	    version: string;
	    android: boolean;
	    installed: boolean;
	
	    static createFrom(source: any = {}) {
	        return new Kernel(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.version = source["version"];
	        this.android = source["android"];
	        this.installed = source["installed"];
	    }
	}
	export class KernelList {
	    kernels: Kernel[];
	    default: string;
	
	    static createFrom(source: any = {}) {
	        return new KernelList(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.kernels = this.convertValues(source["kernels"], Kernel);
	        this.default = source["default"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class ListedPlace {
	    gdid: string;
	    name: string;
	    groupId: string;
	    groupName: string;
	
	    static createFrom(source: any = {}) {
	        return new ListedPlace(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.gdid = source["gdid"];
	        this.name = source["name"];
	        this.groupId = source["groupId"];
	        this.groupName = source["groupName"];
	    }
	}
	export class LogEntry {
	    time: number;
	    uuid: string;
	    message: string;
	    error?: boolean;
	
	    static createFrom(source: any = {}) {
	        return new LogEntry(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.time = source["time"];
	        this.uuid = source["uuid"];
	        this.message = source["message"];
	        this.error = source["error"];
	    }
	}
	export class ProxyQuota {
	    limit: number;
	    used: number;
	    remaining: number;
	    held: number;
	    holdCap: number;
	
	    static createFrom(source: any = {}) {
	        return new ProxyQuota(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.limit = source["limit"];
	        this.used = source["used"];
	        this.remaining = source["remaining"];
	        this.held = source["held"];
	        this.holdCap = source["holdCap"];
	    }
	}
	export class ManagedProxy {
	    id: string;
	    protocol: string;
	    status: string;
	    usedBy: string[];
	
	    static createFrom(source: any = {}) {
	        return new ManagedProxy(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.protocol = source["protocol"];
	        this.status = source["status"];
	        this.usedBy = source["usedBy"];
	    }
	}
	export class ManagedProxies {
	    proxies: ManagedProxy[];
	    quota: ProxyQuota;
	
	    static createFrom(source: any = {}) {
	        return new ManagedProxies(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.proxies = this.convertValues(source["proxies"], ManagedProxy);
	        this.quota = this.convertValues(source["quota"], ProxyQuota);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	export class Place {
	    gdid: string;
	    name: string;
	
	    static createFrom(source: any = {}) {
	        return new Place(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.gdid = source["gdid"];
	        this.name = source["name"];
	    }
	}
	export class PlaceImport {
	    places: Place[];
	    skipped: number;
	    skippedNames: string[];
	
	    static createFrom(source: any = {}) {
	        return new PlaceImport(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.places = this.convertValues(source["places"], Place);
	        this.skipped = source["skipped"];
	        this.skippedNames = source["skippedNames"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class ProxyCheck {
	    host: string;
	    ok: boolean;
	    latencyMs: number;
	    ip: string;
	    countryCode: string;
	    country: string;
	    city: string;
	    timezone: string;
	    error: string;
	    at: number;
	
	    static createFrom(source: any = {}) {
	        return new ProxyCheck(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.host = source["host"];
	        this.ok = source["ok"];
	        this.latencyMs = source["latencyMs"];
	        this.ip = source["ip"];
	        this.countryCode = source["countryCode"];
	        this.country = source["country"];
	        this.city = source["city"];
	        this.timezone = source["timezone"];
	        this.error = source["error"];
	        this.at = source["at"];
	    }
	}
	export class Profile {
	    uuid: string;
	    name: string;
	    ip: string;
	    country: string;
	    startTime: number;
	    running: boolean;
	    paused: boolean;
	    proxy: string;
	    nextProxy: string;
	    group: string;
	    tags: string[];
	    note: string;
	    kernel: string;
	    device: string;
	    check?: ProxyCheck;
	    linkMode: string;
	
	    static createFrom(source: any = {}) {
	        return new Profile(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.uuid = source["uuid"];
	        this.name = source["name"];
	        this.ip = source["ip"];
	        this.country = source["country"];
	        this.startTime = source["startTime"];
	        this.running = source["running"];
	        this.paused = source["paused"];
	        this.proxy = source["proxy"];
	        this.nextProxy = source["nextProxy"];
	        this.group = source["group"];
	        this.tags = source["tags"];
	        this.note = source["note"];
	        this.kernel = source["kernel"];
	        this.device = source["device"];
	        this.check = this.convertValues(source["check"], ProxyCheck);
	        this.linkMode = source["linkMode"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class ProfileDetail {
	    name: string;
	    running: boolean;
	    group: string;
	    tags: string[];
	    note: string;
	    proxy: string;
	    canvasNoise: boolean;
	    followExitLanguage: boolean;
	    identity?: Identity;
	
	    static createFrom(source: any = {}) {
	        return new ProfileDetail(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.name = source["name"];
	        this.running = source["running"];
	        this.group = source["group"];
	        this.tags = source["tags"];
	        this.note = source["note"];
	        this.proxy = source["proxy"];
	        this.canvasNoise = source["canvasNoise"];
	        this.followExitLanguage = source["followExitLanguage"];
	        this.identity = this.convertValues(source["identity"], Identity);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class ProfileForm {
	    name: string;
	    group: string;
	    tags: string[];
	    note: string;
	    proxy: string;
	    keepProxy: boolean;
	    canvasNoise: boolean;
	    followExitLanguage: boolean;
	    kernel: string;
	    fingerprint: Fingerprint;
	    persona: Record<string, any>;
	
	    static createFrom(source: any = {}) {
	        return new ProfileForm(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.name = source["name"];
	        this.group = source["group"];
	        this.tags = source["tags"];
	        this.note = source["note"];
	        this.proxy = source["proxy"];
	        this.keepProxy = source["keepProxy"];
	        this.canvasNoise = source["canvasNoise"];
	        this.followExitLanguage = source["followExitLanguage"];
	        this.kernel = source["kernel"];
	        this.fingerprint = this.convertValues(source["fingerprint"], Fingerprint);
	        this.persona = source["persona"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	
	export class ProxyRequest {
	    count: number;
	
	    static createFrom(source: any = {}) {
	        return new ProxyRequest(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.count = source["count"];
	    }
	}
	export class ProxySave {
	    count: number;
	    bad: string[];
	
	    static createFrom(source: any = {}) {
	        return new ProxySave(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.count = source["count"];
	        this.bad = source["bad"];
	    }
	}
	export class QuickPlan {
	    windows: number;
	    android: number;
	    ld: number;
	    proxy: boolean;
	    region: string;
	
	    static createFrom(source: any = {}) {
	        return new QuickPlan(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.windows = source["windows"];
	        this.android = source["android"];
	        this.ld = source["ld"];
	        this.proxy = source["proxy"];
	        this.region = source["region"];
	    }
	}
	export class QuickResult {
	    names: string[];
	    error: string;
	
	    static createFrom(source: any = {}) {
	        return new QuickResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.names = source["names"];
	        this.error = source["error"];
	    }
	}
	export class WarmSettings {
	    minutesMin: number;
	    minutesMax: number;
	    wanderRatio: number;
	    stayMin: number;
	    stayMax: number;
	    images: boolean;
	
	    static createFrom(source: any = {}) {
	        return new WarmSettings(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.minutesMin = source["minutesMin"];
	        this.minutesMax = source["minutesMax"];
	        this.wanderRatio = source["wanderRatio"];
	        this.stayMin = source["stayMin"];
	        this.stayMax = source["stayMax"];
	        this.images = source["images"];
	    }
	}
	export class Region {
	    id: string;
	    name: string;
	    keywords: string[];
	    targetGdids: string[];
	    places: Place[];
	    warm: WarmSettings;
	    updatedAt: string;
	    version: number;
	
	    static createFrom(source: any = {}) {
	        return new Region(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.keywords = source["keywords"];
	        this.targetGdids = source["targetGdids"];
	        this.places = this.convertValues(source["places"], Place);
	        this.warm = this.convertValues(source["warm"], WarmSettings);
	        this.updatedAt = source["updatedAt"];
	        this.version = source["version"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class StartFailure {
	    uuid: string;
	    message: string;
	
	    static createFrom(source: any = {}) {
	        return new StartFailure(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.uuid = source["uuid"];
	        this.message = source["message"];
	    }
	}
	export class TetherPhone {
	    serial: string;
	    model: string;
	    ip: string;
	    status: string;
	
	    static createFrom(source: any = {}) {
	        return new TetherPhone(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.serial = source["serial"];
	        this.model = source["model"];
	        this.ip = source["ip"];
	        this.status = source["status"];
	    }
	}
	export class WarmTrafficURL {
	    url: string;
	    bytes: number;
	    type: string;
	
	    static createFrom(source: any = {}) {
	        return new WarmTrafficURL(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.url = source["url"];
	        this.bytes = source["bytes"];
	        this.type = source["type"];
	    }
	}
	export class TrafficLog {
	    file: string;
	    profile: string;
	    region: string;
	    startedAt: string;
	    seconds: number;
	    lastResult: string;
	    proxyBytes: number;
	    directBytes: number;
	    cacheBytes: number;
	    cacheHits: number;
	    byType: Record<string, number>;
	    top: WarmTrafficURL[];
	
	    static createFrom(source: any = {}) {
	        return new TrafficLog(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.file = source["file"];
	        this.profile = source["profile"];
	        this.region = source["region"];
	        this.startedAt = source["startedAt"];
	        this.seconds = source["seconds"];
	        this.lastResult = source["lastResult"];
	        this.proxyBytes = source["proxyBytes"];
	        this.directBytes = source["directBytes"];
	        this.cacheBytes = source["cacheBytes"];
	        this.cacheHits = source["cacheHits"];
	        this.byType = source["byType"];
	        this.top = this.convertValues(source["top"], WarmTrafficURL);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class UpdateInfo {
	    current: string;
	    latest: string;
	    available: boolean;
	
	    static createFrom(source: any = {}) {
	        return new UpdateInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.current = source["current"];
	        this.latest = source["latest"];
	        this.available = source["available"];
	    }
	}
	export class Usage {
	    cpu: number;
	    memUsed: number;
	    memTotal: number;
	
	    static createFrom(source: any = {}) {
	        return new Usage(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.cpu = source["cpu"];
	        this.memUsed = source["memUsed"];
	        this.memTotal = source["memTotal"];
	    }
	}
	
	
	export class workStatus {
	    phase: string;
	    label: string;
	    repeat: boolean;
	    cycle: number;
	    cycles: number;
	    cycleTotal: number;
	    cycleDone: number;
	    cycleRunning: number;
	    cycleEndsAt: number;
	    nextCycleAt: number;
	    allEndsAt: number;
	    updatePending: boolean;
	    updateVersion: string;
	    repeatError?: string;
	
	    static createFrom(source: any = {}) {
	        return new workStatus(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.phase = source["phase"];
	        this.label = source["label"];
	        this.repeat = source["repeat"];
	        this.cycle = source["cycle"];
	        this.cycles = source["cycles"];
	        this.cycleTotal = source["cycleTotal"];
	        this.cycleDone = source["cycleDone"];
	        this.cycleRunning = source["cycleRunning"];
	        this.cycleEndsAt = source["cycleEndsAt"];
	        this.nextCycleAt = source["nextCycleAt"];
	        this.allEndsAt = source["allEndsAt"];
	        this.updatePending = source["updatePending"];
	        this.updateVersion = source["updateVersion"];
	        this.repeatError = source["repeatError"];
	    }
	}

}

