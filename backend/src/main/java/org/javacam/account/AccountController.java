package org.javacam.account;

import org.javacam.common.AccountApi;
import java.security.Principal;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.security.web.csrf.CsrfToken;
import org.springframework.web.bind.annotation.*;

@AccountApi
class AccountController {
    private final AccountService service;
    AccountController(AccountService service) { this.service = service; }
    @GetMapping("/api/session")
    Map<String,String> session(Principal principal,CsrfToken token) {
        return Map.of("username",principal == null ? "" : principal.getName(),"csrf",token.getToken());
    }
    record Credentials(String username,String password) {}
    @PostMapping("/api/session/register")
    @ResponseStatus(HttpStatus.CREATED)
    void register(@RequestBody Credentials input) { service.register(input.username,input.password); }
}
