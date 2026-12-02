package org.javacam;

import java.io.IOException;
import java.security.Principal;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.security.web.csrf.CsrfToken;
import org.springframework.web.bind.annotation.*;

@RestController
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
    @GetMapping("/api/reading-records/{job}")
    Map<String,Object> read(Principal principal,@PathVariable String job,
                            @RequestAttribute(name=JobAccess.RETIRED_JOB, required=false) Boolean retired) throws IOException {
        return Boolean.TRUE.equals(retired) ? service.readRetired(principal.getName(),job) : service.read(principal.getName(),job);
    }
    record RecordInput(String documentVersion,int page,String note) {}
    @PostMapping("/api/reading-records/{job}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void save(Principal principal,@PathVariable String job,@RequestBody RecordInput input) throws IOException {
        service.save(principal.getName(), job,input.documentVersion,input.page,input.note);
    }
}
