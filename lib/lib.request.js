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
 *
 * Like 'request', it never throws: an invalid url or header value is reported as
 * an error to the callback. The callback is always called asynchronously, with
 * `this` set to the returned object (as 'request' did with its Request object).
 * Headers whose value is undefined or null are not sent, as with 'request'.
 * A connection that closes before the whole body arrived is reported as an
 * error ('ECONNRESET') instead of returning a truncated body.
 */
module.exports = function Request(_options, _callback)
{
    var options = (typeof _options === "string") ? { url: _options } : (_options || {});
    var headers = definedHeaders(options.headers);
    var currentRequest = null;
    var aborted = false;
    var finished = false;
    var timeoutId = null;

    var handle = {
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
        _callback.call(handle, _error, _response, _body);
    }

    function fail(_message, _code)
    {
        var error = new Error(_message);
        if (_code)
            error.code = _code;
        finish(error);
    }

    function send(_url, _redirectCount)
    {
        var url;
        try
        {
            url = Url.parse(String(_url));
        }
        catch (_error)
        {
            finish(_error);
            return;
        }
        // only plain http is supported; without this check an https url would be requested via http on port 80
        if (url.protocol !== "http:" || !url.hostname)
        {
            fail("Invalid URI \"" + _url + "\" (only http urls with a host are supported)");
            return;
        }

        try
        {
            currentRequest = Http.request({
                hostname: url.hostname,
                port: url.port,
                path: url.path,
                method: "GET",
                headers: headers
            }, onResponse);
            currentRequest.on("error", function (_error) { finish(_error); });
            currentRequest.end();
        }
        catch (_error)
        {
            // http.request throws on invalid header values, unescaped characters in the path, an invalid port, ...
            if (currentRequest)
                currentRequest.abort();
            finish(_error);
        }

        function onResponse(_response)
        {
            var location = _response.headers["location"];
            if (_response.statusCode >= 300 && _response.statusCode < 400 && location)
            {
                _response.resume();
                if (_redirectCount >= MAX_REDIRECTS)
                {
                    fail("Exceeded maxRedirects. Probably stuck in a redirect loop " + _url);
                    return;
                }
                if (!aborted && !finished)
                    send(Url.resolve(_url, location), _redirectCount + 1);
                return;
            }

            var chunks = [];
            _response.on("data", function (_chunk) { chunks.push(_chunk); });
            _response.on("end", function () { finish(null, _response, Buffer.concat(chunks).toString("utf8")); });
            _response.on("error", function (_error) { finish(_error); });
            // 'aborted' is deprecated in newer Node versions, 'close' without a complete response covers them
            _response.on("aborted", function () { fail("socket hang up", "ECONNRESET"); });
            _response.on("close", function () {
                if (!_response.complete)
                    fail("socket hang up", "ECONNRESET");
            });
        }
    }

    if (options.timeout > 0)
    {
        timeoutId = setTimeout(function () {
            timeoutId = null;
            // abort first: if the callback throws, the request would otherwise stay open
            if (currentRequest)
                currentRequest.abort();
            fail("ETIMEDOUT: no response from " + options.url + " within " + options.timeout + " ms", "ETIMEDOUT");
        }, options.timeout);
    }

    // start on the next tick, so the callback is never called synchronously, not even for an invalid url
    process.nextTick(function () {
        if (!aborted && !finished)
            send(options.url, 0);
    });

    return handle;
};


function definedHeaders(_headers)
{
    var headers = {};
    if (!_headers)
        return headers;
    Object.keys(_headers).forEach(function (_name) {
        if (_headers[_name] !== undefined && _headers[_name] !== null)
            headers[_name] = _headers[_name];
    });
    return headers;
}
