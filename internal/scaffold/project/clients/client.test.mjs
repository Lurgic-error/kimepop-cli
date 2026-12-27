import {Client} from './client.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
test('reject unsafe origins and unknown operations',async()=>{
 assert.throws(()=>new Client('http://example.invalid'))
 await assert.rejects(new Client('https://example.invalid').call(''))
})
