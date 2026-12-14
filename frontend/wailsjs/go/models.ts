export namespace main {
	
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
	export class LogEntry {
	    time: number;
	    uuid: string;
	    message: string;
	
	    static createFrom(source: any = {}) {
	        return new LogEntry(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.time = source["time"];
	        this.uuid = source["uuid"];
	        this.message = source["message"];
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
	    viewUrl: string;
	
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
	        this.viewUrl = source["viewUrl"];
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

}

