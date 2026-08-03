const Redis = require("ioredis");
const { hostname } = require("zod");

const redis = new Redis({
    host: process.env.REDIS_HOST || "localhost",
    port: process.env.REDIS_PORT || 6379,
    lazyConnect: true,
    maxRetriesPerRequest: null,
})

redis.on('connect', ()=>{
    console.log("[*] Redis connected")
})

redis.on("error", (err)=>{
    console.log("[*] Redis Error:", err)
})


module.exports = redis;