export namespace main {
	
	export class Profile {
	    uuid: string;
	    name: string;
	    state: string;
	    ip: string;
	    country: string;
	    startTime: number;
	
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

