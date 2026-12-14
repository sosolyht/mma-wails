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
	    state: string;
	    ip: string;
	    country: string;
	    startTime: number;
	    running: boolean;
	    preview: boolean;
	
	    static createFrom(source: any = {}) {
	        return new Profile(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.uuid = source["uuid"];
	        this.name = source["name"];
	        this.state = source["state"];
	        this.ip = source["ip"];
	        this.country = source["country"];
	        this.startTime = source["startTime"];
	        this.running = source["running"];
	        this.preview = source["preview"];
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

