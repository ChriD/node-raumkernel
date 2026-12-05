'use strict';
var Http = require('http');
var Url = require('url');

var MAX_REDIRECTS = 10;

/**
 * Minimal replacement for the 'request' package, covering what the kernel uses:
 * a plain HTTP GET with optional headers, the body returned as an utf8 string.
 * Redirects are followed like 'request' does for GET (the Raumfeld host answers
 * /ping, /listDevices, /getZones, ... with a 307 to a session specific path).
 *
 * Request({ url: "http://...", headers: {...}, timeout: 1500 }, function (error, response, body) {})
 *
 * timeout (ms, optional) limits the whole request including redirects. When it
 * expires, the request is aborted and the callback gets an error with code
 * 'ETIMEDOUT'. Without timeout there is no limit.
 *
 * Returns an object with abort(). As with 'request', the callback is never called
 * after abort(), and it is called at most once.
 */
module.exports = function Request(_options, _callback)
{
    var options = (typeof _options === "string") ? { url: _options } : _options;
    var headers = options.headers || {};
    var currentRequest = null;
    var aborted = false;
    var finished = false;
    var timeoutId = null;

    function clearTimer()
    {
        if (timeoutId)
            clearTimeout(timeoutId);
        timeoutId = null;
    }

    function finish(_error, _response, _body)
    {
        if (finished || aborted)
            return;
        finished = true;
        clearTimer();
        _callback(_error, _response, _body);
    }

    if (options.timeout > 0)
    {
        timeoutId = setTimeout(function () {
            timeoutId = null;
            var error = new Error("ETIMEDOUT: no response from " + options.url + " within " + options.timeout + " ms");
            error.code = "ETIMEDOUT";
            finish(error);
            if (currentRequest)
                currentRequest.abort();
        }, options.timeout);
    }

    function send(_url, _redirectCount)
    {
        var url = Url.parse(_url);

        currentRequest = Http.request({
            hostname: url.hostname,
            port: url.port,
            path: url.path,
            method: "GET",
            headers: headers
        }, function (_response) {
            var location = _response.headers["location"];
            if (_response.statusCode >= 300 && _response.statusCode < 400 && location)
            {
                _response.resume();
                if (_redirectCount >= MAX_REDIRECTS)
                {
                    finish(new Error("Exceeded maxRedirects. Probably stuck in a redirect loop " + _url));
                    return;
                }
                if (!aborted && !finished)
                    send(Url.resolve(_url, location), _redirectCount + 1);
                return;
            }

            var chunks = [];
            _response.on("data", function (_chunk) { chunks.push(_chunk); });
            _response.on("end", function () { finish(null, _response, Buffer.concat(chunks).toString("utf8")); });
            _response.on("aborted", function () { finish(new Error("socket hang up")); });
            _response.on("error", function (_error) { finish(_error); });
        });

        currentRequest.on("error", function (_error) { finish(_error); });
        currentRequest.end();
    }

    send(options.url, 0);

    return {
        abort: function ()
        {
            if (aborted || finished)
                return;
            aborted = true;
            clearTimer();
            if (currentRequest)
                currentRequest.abort();
        }
    };
};
